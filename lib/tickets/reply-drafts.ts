import { and, eq, inArray } from "drizzle-orm";
import { ticketReplyDrafts } from "@/db/schema/reply-drafts";
import { db } from "@/lib/db";

export interface ReplyDraft {
  content: string;
  isInternal: boolean;
  updatedAt: Date;
}

export async function getReplyDraft(
  ticketId: string,
  userId: string
): Promise<ReplyDraft | null> {
  const [row] = await db
    .select({
      content: ticketReplyDrafts.content,
      isInternal: ticketReplyDrafts.isInternal,
      updatedAt: ticketReplyDrafts.updatedAt,
    })
    .from(ticketReplyDrafts)
    .where(
      and(
        eq(ticketReplyDrafts.ticketId, ticketId),
        eq(ticketReplyDrafts.userId, userId)
      )
    )
    .limit(1);
  return row ?? null;
}

/** Drives the "Draft" marker on the /tickets list: which of these tickets the
 * caller has an unsent draft on. Only the caller's own rows are queried. */
export async function getDraftMarkers(
  ticketIds: string[],
  userId: string
): Promise<{ mine: Set<string> }> {
  if (ticketIds.length === 0) {
    return { mine: new Set() };
  }
  const rows = await db
    .select({ ticketId: ticketReplyDrafts.ticketId })
    .from(ticketReplyDrafts)
    .where(
      and(
        inArray(ticketReplyDrafts.ticketId, ticketIds),
        eq(ticketReplyDrafts.userId, userId)
      )
    );
  return { mine: new Set(rows.map((r) => r.ticketId)) };
}

export async function deleteReplyDraft(ticketId: string, userId: string) {
  await db
    .delete(ticketReplyDrafts)
    .where(
      and(
        eq(ticketReplyDrafts.ticketId, ticketId),
        eq(ticketReplyDrafts.userId, userId)
      )
    );
}
