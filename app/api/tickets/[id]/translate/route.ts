import { createId } from "@paralleldrive/cuid2";
import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ADMIN_ROLE, AGENT_ROLE } from "@/config/platform";
import { ticketComments, tickets, ticketTranslations } from "@/db/schema";
import { AiProviderError } from "@/lib/ai/client";
import {
  hashTranslationSource,
  translateTextToEnglish,
} from "@/lib/ai/translate";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAiTranslateSettings } from "@/lib/integration-settings";
import { checkRateLimit } from "@/lib/rate-limit";
import { publishTicketTranslationCreated } from "@/lib/realtime";
import { richTextToPlainText } from "@/lib/rich-text";
import { resolveMergedTicketId } from "@/lib/tickets/merge";

async function requireAgentSession(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user || session.user.banned) {
    return null;
  }
  if (session.user.role !== AGENT_ROLE && session.user.role !== ADMIN_ROLE) {
    return null;
  }
  return session;
}

// POST — translate one message (ticket description or a comment) to English.
// Cached per message in ticket_translations so other agents see it instantly.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAgentSession(request);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const { id: requestedId } = await params;
  const ticketId = await resolveMergedTicketId(requestedId);

  let body: { messageKey?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const messageKey =
    typeof body.messageKey === "string" ? body.messageKey.trim() : "";
  if (!messageKey) {
    return NextResponse.json({ error: "Invalid message." }, { status: 400 });
  }

  // Resolve the source message.
  let content: string | null = null;
  if (messageKey === "description") {
    const [ticket] = await db
      .select({ description: tickets.description })
      .from(tickets)
      .where(eq(tickets.id, ticketId))
      .limit(1);
    if (!ticket) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }
    content = ticket.description;
  } else {
    const [comment] = await db
      .select({ content: ticketComments.content })
      .from(ticketComments)
      .where(
        and(
          eq(ticketComments.id, messageKey),
          eq(ticketComments.ticketId, ticketId)
        )
      )
      .limit(1);
    if (!comment) {
      return NextResponse.json(
        { error: "Message not found." },
        { status: 404 }
      );
    }
    content = comment.content;
  }

  const plainText = richTextToPlainText(content).trim();
  if (!plainText) {
    return NextResponse.json(
      { error: "Nothing to translate in this message." },
      { status: 400 }
    );
  }

  const sourceHash = hashTranslationSource(plainText);
  const [cached] = await db
    .select({
      sourceLanguage: ticketTranslations.sourceLanguage,
      sourceHash: ticketTranslations.sourceHash,
      translatedContent: ticketTranslations.translatedContent,
    })
    .from(ticketTranslations)
    .where(
      and(
        eq(ticketTranslations.ticketId, ticketId),
        eq(ticketTranslations.messageKey, messageKey)
      )
    )
    .limit(1);
  if (cached && cached.sourceHash === sourceHash) {
    return NextResponse.json({
      language: cached.sourceLanguage ?? "Unknown",
      translatedContent: cached.translatedContent,
    });
  }

  if (!(await getAiTranslateSettings())) {
    return NextResponse.json(
      { error: "AI translation is not configured." },
      { status: 409 }
    );
  }

  const { allowed } = await checkRateLimit({
    action: "ticket_translate",
    key: session.user.id,
    limit: 30,
    windowMinutes: 10,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many translations. Please try again later." },
      { status: 429 }
    );
  }

  try {
    const result = await translateTextToEnglish(plainText);
    const now = new Date();
    await db
      .insert(ticketTranslations)
      .values({
        id: createId(),
        ticketId,
        messageKey,
        sourceHash,
        sourceLanguage: result.language,
        translatedContent: result.translatedContent,
        model: result.model,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [ticketTranslations.ticketId, ticketTranslations.messageKey],
        set: {
          sourceHash,
          sourceLanguage: result.language,
          translatedContent: result.translatedContent,
          model: result.model,
          createdAt: now,
        },
      });

    await publishTicketTranslationCreated(ticketId).catch((err) =>
      console.error("[realtime.translation_created]", err)
    );

    return NextResponse.json({
      language: result.language,
      translatedContent: result.translatedContent,
    });
  } catch (error) {
    if (error instanceof AiProviderError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    console.error("[POST /api/tickets/[id]/translate]", error);
    return NextResponse.json(
      { error: "Failed to translate the message." },
      { status: 500 }
    );
  }
}
