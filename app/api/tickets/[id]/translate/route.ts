import { createId } from "@paralleldrive/cuid2";
import { and, eq, inArray } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ADMIN_ROLE, AGENT_ROLE } from "@/config/platform";
import { ticketComments, tickets, ticketTranslations } from "@/db/schema";
import { AiProviderError } from "@/lib/ai/client";
import {
  chunkTranslationInputs,
  hashTranslationSource,
  translateTextBatchToEnglish,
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

const MAX_BULK_TRANSLATE_KEYS = 100;

type BulkTranslationResult =
  | { language: string; translatedContent: string }
  | { error: string };

async function loadMessageTexts(
  ticketId: string,
  keys: string[]
): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  if (keys.includes("description")) {
    const [ticket] = await db
      .select({ description: tickets.description })
      .from(tickets)
      .where(eq(tickets.id, ticketId))
      .limit(1);
    if (ticket) {
      texts.set("description", ticket.description);
    }
  }
  const commentKeys = keys.filter((key) => key !== "description");
  if (commentKeys.length > 0) {
    const comments = await db
      .select({ content: ticketComments.content, id: ticketComments.id })
      .from(ticketComments)
      .where(
        and(
          eq(ticketComments.ticketId, ticketId),
          inArray(ticketComments.id, commentKeys)
        )
      );
    for (const comment of comments) {
      texts.set(comment.id, comment.content);
    }
  }
  return texts;
}

async function saveTranslation(input: {
  messageKey: string;
  model: string;
  sourceHash: string;
  sourceLanguage: string;
  ticketId: string;
  translatedContent: string;
}): Promise<void> {
  const now = new Date();
  await db
    .insert(ticketTranslations)
    .values({
      id: createId(),
      ticketId: input.ticketId,
      messageKey: input.messageKey,
      sourceHash: input.sourceHash,
      sourceLanguage: input.sourceLanguage,
      translatedContent: input.translatedContent,
      model: input.model,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [ticketTranslations.ticketId, ticketTranslations.messageKey],
      set: {
        sourceHash: input.sourceHash,
        sourceLanguage: input.sourceLanguage,
        translatedContent: input.translatedContent,
        model: input.model,
        createdAt: now,
      },
    });
}

async function handleBulkTranslate(
  ticketId: string,
  userId: string,
  rawKeys: unknown[]
) {
  const keys = Array.from(
    new Set(
      rawKeys
        .filter((key): key is string => typeof key === "string")
        .map((key) => key.trim())
        .filter(Boolean)
    )
  );
  if (keys.length === 0) {
    return NextResponse.json({ error: "Invalid message." }, { status: 400 });
  }
  if (keys.length > MAX_BULK_TRANSLATE_KEYS) {
    return NextResponse.json(
      { error: "Too many messages to translate at once." },
      { status: 400 }
    );
  }

  const results: Record<string, BulkTranslationResult> = {};
  const texts = await loadMessageTexts(ticketId, keys);
  const cachedRows = await db
    .select({
      messageKey: ticketTranslations.messageKey,
      sourceHash: ticketTranslations.sourceHash,
      sourceLanguage: ticketTranslations.sourceLanguage,
      translatedContent: ticketTranslations.translatedContent,
    })
    .from(ticketTranslations)
    .where(
      and(
        eq(ticketTranslations.ticketId, ticketId),
        inArray(ticketTranslations.messageKey, keys)
      )
    );
  const cached = new Map(cachedRows.map((row) => [row.messageKey, row]));
  const pending: {
    key: string;
    sourceHash: string;
    text: string;
  }[] = [];

  for (const key of keys) {
    const raw = texts.get(key);
    if (raw === undefined) {
      results[key] = { error: "Message not found." };
      continue;
    }
    const plainText = richTextToPlainText(raw).trim();
    if (!plainText) {
      results[key] = { error: "Nothing to translate in this message." };
      continue;
    }
    const sourceHash = hashTranslationSource(plainText);
    const cachedRow = cached.get(key);
    if (cachedRow && cachedRow.sourceHash === sourceHash) {
      results[key] = {
        language: cachedRow.sourceLanguage ?? "Unknown",
        translatedContent: cachedRow.translatedContent,
      };
      continue;
    }
    pending.push({ key, sourceHash, text: plainText });
  }

  if (pending.length === 0) {
    return NextResponse.json({ results });
  }
  if (!(await getAiTranslateSettings())) {
    return NextResponse.json(
      { error: "AI translation is not configured." },
      { status: 409 }
    );
  }

  const pendingByKey = new Map(pending.map((item) => [item.key, item]));
  const chunks = chunkTranslationInputs(
    pending.map((item) => ({ key: item.key, text: item.text }))
  );
  const { allowed } = await checkRateLimit({
    action: "ticket_translate",
    key: userId,
    limit: 30,
    windowMinutes: 10,
    count: chunks.length,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many translations. Please try again later." },
      { status: 429 }
    );
  }

  let anySaved = false;
  for (const chunk of chunks) {
    try {
      const translated = await translateTextBatchToEnglish(chunk);
      for (const item of chunk) {
        const source = pendingByKey.get(item.key);
        const result = translated.get(item.key);
        if (!(source && result)) {
          results[item.key] = {
            error: "The AI provider returned an invalid translation.",
          };
          continue;
        }
        await saveTranslation({
          ticketId,
          messageKey: item.key,
          sourceHash: source.sourceHash,
          sourceLanguage: result.language,
          translatedContent: result.translatedContent,
          model: result.model,
        });
        results[item.key] = {
          language: result.language,
          translatedContent: result.translatedContent,
        };
        anySaved = true;
      }
    } catch (error) {
      if (error instanceof AiProviderError) {
        for (const item of chunk) {
          results[item.key] = { error: error.message };
        }
      } else {
        console.error("[POST /api/tickets/[id]/translate] bulk", error);
        for (const item of chunk) {
          results[item.key] = {
            error: "Failed to translate the message.",
          };
        }
      }
    }
  }

  if (anySaved) {
    await publishTicketTranslationCreated(ticketId).catch((err) =>
      console.error("[realtime.translation_created]", err)
    );
  }
  return NextResponse.json({ results });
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

  let body: { messageKey?: unknown; messageKeys?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (Array.isArray(body.messageKeys)) {
    return handleBulkTranslate(ticketId, session.user.id, body.messageKeys);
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
