ALTER TABLE "users" ADD COLUMN "sessions_dirty_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "stitched_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "task_sessions_user_started_idx" ON "task_sessions" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "task_sessions_user_issue_idx" ON "task_sessions" USING btree ("user_id","issue_key");