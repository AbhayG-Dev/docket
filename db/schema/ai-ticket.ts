import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "@/db/schema/auth";
import { tickets } from "@/db/schema/tickets";

// One AI-written (or agent-edited) handoff summary per ticket. `status`
// covers the async worker run so every viewing agent sees "Generating…".
// `coveredMessageCount` is description + comment count at generation time —
// anything newer makes the summary stale.
export const ticketSummaries = pgTable("ticket_summaries", {
  ticketId: text("ticket_id")
    .primaryKey()
    .references(() => tickets.id, { onDelete: "cascade" }),
  content: text("content").notNull().default(""),
  model: text("model"),
  status: text("status").notNull().default("generating"), // "generating" | "ready" | "failed"
  error: text("error"),
  coveredMessageCount: integer("covered_message_count").notNull().default(0),
  isEdited: boolean("is_edited").notNull().default(false),
  editedById: text("edited_by_id").references(() => user.id, {
    onDelete: "set null",
  }),
  editedByName: text("edited_by_name"),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  generatedAt: timestamp("generated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Cached English translation for one ticket message. `messageKey` is
// "description" for the ticket's original description, or the comment id.
// `sourceHash` invalidates a cache entry if the stored content ever changes.
export const ticketTranslations = pgTable(
  "ticket_translations",
  {
    id: text("id").primaryKey(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    messageKey: text("message_key").notNull(),
    sourceHash: text("source_hash").notNull(),
    sourceLanguage: text("source_language"),
    translatedContent: text("translated_content").notNull(),
    model: text("model"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("ticket_translations_ticket_message_idx").on(
      t.ticketId,
      t.messageKey
    ),
    index("ticket_translations_ticket_id_idx").on(t.ticketId),
  ]
);
