import { asc, eq } from "drizzle-orm";
import { ticketComments, tickets } from "@/db/schema";
import { AiProviderError, chatComplete } from "@/lib/ai/client";
import { buildSummaryMessages } from "@/lib/ai/prompts";
import { db } from "@/lib/db";
import { getAiSummarySettings } from "@/lib/integration-settings";
import { richTextToPlainText } from "@/lib/rich-text";

const MAX_TRANSCRIPT_CHARS = 20_000;
const MAX_MESSAGE_CHARS = 4000;
const MAX_DESCRIPTION_CHARS = 4000;

export interface TranscriptComment {
  authorName: string;
  authorRole: string;
  content: string;
  createdAt: Date;
  isInternal: boolean;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function roleLabel(comment: TranscriptComment): string {
  if (comment.isInternal) {
    return "Internal note";
  }
  if (comment.authorRole === "customer") {
    return "Customer";
  }
  return comment.authorRole === "admin" ? "Admin" : "Agent";
}

function formatComment(comment: TranscriptComment): string | null {
  const text = richTextToPlainText(comment.content).trim();
  if (!text) {
    return null;
  }
  const date = comment.createdAt.toISOString().slice(0, 10);
  const internal = comment.isInternal ? " (internal note)" : "";
  return `[${date}] ${roleLabel(comment)} — ${comment.authorName}${internal}: ${clip(text, MAX_MESSAGE_CHARS)}`;
}

/** Formats the comment thread oldest→newest under a character budget, keeping
 * the newest messages and noting how many older ones were dropped. */
export function buildTranscript(
  comments: TranscriptComment[],
  budget = MAX_TRANSCRIPT_CHARS
): { text: string; truncated: boolean } {
  const lines: string[] = [];
  let used = 0;
  let omitted = 0;

  for (let i = comments.length - 1; i >= 0; i--) {
    const line = formatComment(comments[i]);
    if (!line) {
      continue;
    }
    if (used + line.length + 1 > budget) {
      omitted = i + 1;
      break;
    }
    lines.unshift(line);
    used += line.length + 1;
  }

  const prefix = omitted > 0 ? `[${omitted} earlier message(s) omitted]\n` : "";
  return { text: prefix + lines.join("\n"), truncated: omitted > 0 };
}

export interface GeneratedSummary {
  content: string;
  coveredMessageCount: number;
  model: string;
}

/** Loads the ticket thread, asks the configured provider for a handoff
 * summary, and returns it ready to store. Throws AiProviderError with a
 * user-safe message on failure. */
export async function generateTicketSummary(
  ticketId: string
): Promise<GeneratedSummary> {
  const settings = await getAiSummarySettings();
  if (!settings) {
    throw new AiProviderError("AI summary is not configured.");
  }

  const [ticket] = await db
    .select({
      subject: tickets.subject,
      description: tickets.description,
    })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .limit(1);
  if (!ticket) {
    throw new AiProviderError("Ticket not found.");
  }

  const comments = await db
    .select({
      authorName: ticketComments.authorName,
      authorRole: ticketComments.authorRole,
      content: ticketComments.content,
      createdAt: ticketComments.createdAt,
      isInternal: ticketComments.isInternal,
    })
    .from(ticketComments)
    .where(eq(ticketComments.ticketId, ticketId))
    .orderBy(asc(ticketComments.createdAt));

  const description = richTextToPlainText(ticket.description).trim();
  const { text, truncated } = buildTranscript(comments);

  const content = await chatComplete(
    settings,
    buildSummaryMessages({
      subject: ticket.subject,
      description: clip(description, MAX_DESCRIPTION_CHARS),
      transcript: text,
      truncated,
    })
  );

  return {
    content,
    coveredMessageCount: comments.length + 1,
    model: settings.model,
  };
}
