import { and, eq, ne } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ADMIN_ROLE, AGENT_ROLE } from "@/config/platform";
import { ticketSummaries, tickets } from "@/db/schema";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAiSummarySettings } from "@/lib/integration-settings";
import { checkRateLimit } from "@/lib/rate-limit";
import { publishTicketSummaryUpdated } from "@/lib/realtime";
import { resolveMergedTicketId } from "@/lib/tickets/merge";
import {
  getTicketMessageCount,
  getTicketSummary,
} from "@/lib/tickets/summaries";
import { enqueueJob } from "@/lib/worker/enqueue";
import { JOB_NAMES } from "@/lib/worker/job-types";

const MAX_SUMMARY_EDIT_LENGTH = 20_000;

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

async function ticketExists(ticketId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: tickets.id })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .limit(1);
  return Boolean(row);
}

// GET — current summary + message count for staleness + whether AI is configured.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAgentSession(request);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const { id: requestedId } = await params;
  const ticketId = await resolveMergedTicketId(requestedId);
  if (!(await ticketExists(ticketId))) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const [summary, currentMessageCount, settings] = await Promise.all([
    getTicketSummary(ticketId),
    getTicketMessageCount(ticketId),
    getAiSummarySettings(),
  ]);

  return NextResponse.json({
    aiConfigured: settings !== null,
    currentMessageCount,
    summary,
  });
}

// POST — start (or restart) summary generation in the background worker.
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
  if (!(await ticketExists(ticketId))) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  let replaceEdited = false;
  try {
    const text = await request.text();
    if (text) {
      const body = JSON.parse(text) as { replaceEdited?: unknown };
      replaceEdited = body?.replaceEdited === true;
    }
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const settings = await getAiSummarySettings();
  if (!settings) {
    return NextResponse.json(
      { error: "AI summary is not configured." },
      { status: 409 }
    );
  }

  const existing = await getTicketSummary(ticketId);
  if (existing?.status === "generating") {
    return NextResponse.json({ status: "generating" }, { status: 202 });
  }
  if (existing?.isEdited && !replaceEdited) {
    return NextResponse.json(
      {
        error:
          "Regenerating will replace the edited summary. Confirm to continue.",
      },
      { status: 409 }
    );
  }

  const { allowed } = await checkRateLimit({
    action: "ticket_summary_generate",
    key: session.user.id,
    limit: 10,
    windowMinutes: 10,
  });
  if (!allowed) {
    return NextResponse.json(
      { error: "Too many summary generations. Please try again later." },
      { status: 429 }
    );
  }

  const now = new Date();
  await db
    .insert(ticketSummaries)
    .values({
      ticketId,
      content: existing?.content ?? "",
      coveredMessageCount: existing?.coveredMessageCount ?? 0,
      status: "generating",
      error: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: ticketSummaries.ticketId,
      set: { status: "generating", error: null, updatedAt: now },
    });

  await enqueueJob(
    JOB_NAMES.TICKET_SUMMARY_GENERATE,
    { ticketId },
    { singletonKey: ticketId }
  );

  await publishTicketSummaryUpdated(ticketId).catch((err) =>
    console.error("[realtime.summary_updated]", err)
  );

  return NextResponse.json({ status: "generating" }, { status: 202 });
}

// PATCH — save an agent's manual edit to the summary.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAgentSession(request);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const { id: requestedId } = await params;
  const ticketId = await resolveMergedTicketId(requestedId);

  let body: { content?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (
    typeof body.content !== "string" ||
    !body.content.trim() ||
    body.content.length > MAX_SUMMARY_EDIT_LENGTH
  ) {
    return NextResponse.json(
      { error: "Write a summary to save." },
      { status: 400 }
    );
  }

  const existing = await getTicketSummary(ticketId);
  if (!existing) {
    return NextResponse.json({ error: "No summary to edit." }, { status: 404 });
  }
  if (existing.status !== "ready" && existing.status !== "failed") {
    return NextResponse.json(
      { error: "Summary is still generating. Try again when it finishes." },
      { status: 409 }
    );
  }

  const now = new Date();
  const [updated] = await db
    .update(ticketSummaries)
    .set({
      content: body.content.trim(),
      status: "ready",
      error: null,
      isEdited: true,
      editedAt: now,
      editedById: session.user.id,
      editedByName: session.user.name ?? session.user.email,
      updatedAt: now,
    })
    .where(
      and(
        eq(ticketSummaries.ticketId, ticketId),
        ne(ticketSummaries.status, "generating")
      )
    )
    .returning({ ticketId: ticketSummaries.ticketId });
  if (!updated) {
    return NextResponse.json(
      { error: "Summary is still generating. Try again when it finishes." },
      { status: 409 }
    );
  }

  await publishTicketSummaryUpdated(ticketId).catch((err) =>
    console.error("[realtime.summary_updated]", err)
  );

  return NextResponse.json({ summary: await getTicketSummary(ticketId) });
}
