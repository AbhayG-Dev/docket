import { and, eq } from "drizzle-orm";
import type { Job } from "pg-boss";
import { ticketSummaries } from "@/db/schema";
import { AiProviderError } from "@/lib/ai/client";
import { generateTicketSummary } from "@/lib/ai/summary";
import { db } from "@/lib/db";
import { publishTicketSummaryUpdated } from "@/lib/realtime";
import type { TicketSummaryGeneratePayload } from "@/lib/worker/job-types";

export async function handleTicketSummaryGenerate(
  jobs: Job<TicketSummaryGeneratePayload>[]
) {
  for (const job of jobs) {
    await processJob(job);
  }
}

async function processJob(job: Job<TicketSummaryGeneratePayload>) {
  const { ticketId } = job.data;

  // The row must still exist and be waiting on a run (a deleted ticket or a
  // re-triggered generation that already finished skips this job).
  const [row] = await db
    .select({ status: ticketSummaries.status })
    .from(ticketSummaries)
    .where(eq(ticketSummaries.ticketId, ticketId))
    .limit(1);
  if (row?.status !== "generating") {
    return;
  }

  try {
    const result = await generateTicketSummary(ticketId);
    const now = new Date();
    const [updated] = await db
      .update(ticketSummaries)
      .set({
        content: result.content,
        model: result.model,
        status: "ready",
        error: null,
        coveredMessageCount: result.coveredMessageCount,
        isEdited: false,
        editedAt: null,
        editedById: null,
        editedByName: null,
        generatedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(ticketSummaries.ticketId, ticketId),
          eq(ticketSummaries.status, "generating")
        )
      )
      .returning({ ticketId: ticketSummaries.ticketId });
    if (!updated) {
      return;
    }
    await publishTicketSummaryUpdated(ticketId).catch((err) =>
      console.error("[realtime.summary_updated]", err)
    );
  } catch (error) {
    const message =
      error instanceof AiProviderError
        ? error.message
        : "Failed to generate summary.";
    console.error("[worker.ticket-summary]", ticketId, error);
    await db
      .update(ticketSummaries)
      .set({ status: "failed", error: message, updatedAt: new Date() })
      .where(
        and(
          eq(ticketSummaries.ticketId, ticketId),
          eq(ticketSummaries.status, "generating")
        )
      );
  }
}
