import { and, count, eq, lt } from "drizzle-orm";
import { ticketComments, ticketSummaries } from "@/db/schema";
import { db } from "@/lib/db";

export const SUMMARY_GENERATING_TIMEOUT_MS = 3 * 60 * 1000;
export const SUMMARY_TIMEOUT_ERROR =
  "Summary generation timed out. Please try again.";

export function isSummaryGenerationStale(
  updatedAt: Date,
  now: number = Date.now()
): boolean {
  return now - updatedAt.getTime() > SUMMARY_GENERATING_TIMEOUT_MS;
}

export interface TicketSummaryView {
  content: string;
  coveredMessageCount: number;
  editedAt: string | null;
  editedByName: string | null;
  error: string | null;
  generatedAt: string;
  isEdited: boolean;
  status: "failed" | "generating" | "ready";
}

export function toSummaryView(
  row: typeof ticketSummaries.$inferSelect
): TicketSummaryView {
  return {
    content: row.content,
    coveredMessageCount: row.coveredMessageCount,
    editedAt: row.editedAt?.toISOString() ?? null,
    editedByName: row.editedByName,
    error: row.error,
    generatedAt: row.generatedAt.toISOString(),
    isEdited: row.isEdited,
    status: row.status as TicketSummaryView["status"],
  };
}

export async function getTicketSummary(
  ticketId: string
): Promise<TicketSummaryView | null> {
  const [row] = await db
    .select()
    .from(ticketSummaries)
    .where(eq(ticketSummaries.ticketId, ticketId))
    .limit(1);
  if (!row) {
    return null;
  }
  if (row.status !== "generating" || !isSummaryGenerationStale(row.updatedAt)) {
    return toSummaryView(row);
  }

  const now = new Date();
  const cutoff = new Date(now.getTime() - SUMMARY_GENERATING_TIMEOUT_MS);
  const [expired] = await db
    .update(ticketSummaries)
    .set({
      status: "failed",
      error: SUMMARY_TIMEOUT_ERROR,
      updatedAt: now,
    })
    .where(
      and(
        eq(ticketSummaries.ticketId, ticketId),
        eq(ticketSummaries.status, "generating"),
        lt(ticketSummaries.updatedAt, cutoff)
      )
    )
    .returning();
  if (expired) {
    return toSummaryView(expired);
  }

  const [latest] = await db
    .select()
    .from(ticketSummaries)
    .where(eq(ticketSummaries.ticketId, ticketId))
    .limit(1);
  return latest ? toSummaryView(latest) : null;
}

/** Description counts as one message, plus every comment (internal notes
 * included — the summary covers them). Must match what the summary worker
 * records in coveredMessageCount. */
export async function getTicketMessageCount(ticketId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(ticketComments)
    .where(eq(ticketComments.ticketId, ticketId));
  return (row?.value ?? 0) + 1;
}
