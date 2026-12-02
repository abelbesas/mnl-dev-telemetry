ALTER TABLE "ticket_drafts" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_drafts" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_drafts" ADD COLUMN "jira_issue_key" text;--> statement-breakpoint
ALTER TABLE "ticket_drafts" ADD COLUMN "sync_error" text;