CREATE TABLE "ticket_summaries" (
	"ticket_id" text PRIMARY KEY NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"model" text,
	"status" text DEFAULT 'generating' NOT NULL,
	"error" text,
	"covered_message_count" integer DEFAULT 0 NOT NULL,
	"is_edited" boolean DEFAULT false NOT NULL,
	"edited_by_id" text,
	"edited_by_name" text,
	"edited_at" timestamp with time zone,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_translations" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"message_key" text NOT NULL,
	"source_hash" text NOT NULL,
	"source_language" text,
	"translated_content" text NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_base_url" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_api_key_encrypted" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_model" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_last_tested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_last_test_ok" boolean;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_summary_last_test_error" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_base_url" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_api_key_encrypted" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_model" text;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_last_tested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_last_test_ok" boolean;--> statement-breakpoint
ALTER TABLE "integration_settings" ADD COLUMN "ai_translate_last_test_error" text;--> statement-breakpoint
ALTER TABLE "ticket_summaries" ADD CONSTRAINT "ticket_summaries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_summaries" ADD CONSTRAINT "ticket_summaries_edited_by_id_user_id_fk" FOREIGN KEY ("edited_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_translations" ADD CONSTRAINT "ticket_translations_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_translations_ticket_message_idx" ON "ticket_translations" USING btree ("ticket_id","message_key");--> statement-breakpoint
CREATE INDEX "ticket_translations_ticket_id_idx" ON "ticket_translations" USING btree ("ticket_id");