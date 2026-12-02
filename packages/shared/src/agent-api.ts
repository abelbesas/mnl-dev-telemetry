import { z } from "zod";
import { issueKeySchema } from "./events";

/**
 * Agent-facing API contracts for the MCP server (Phase 3, spec §4.4).
 *
 * Two endpoints beyond event ingestion:
 *  - `GET  /api/agent/my-tasks` — the ONE read scope an agent token has:
 *    the token owner's own data, current local day only (spec §2.4/§5).
 *  - `POST /api/agent/tickets`  — creates a DRAFT ticket in our DB. It never
 *    reaches Jira directly; dashboard approval pushes it out (constraint 3).
 *
 * PRIVACY (spec §2): free-text fields are agent-written summaries the dev's
 * agent chose to submit. Lengths are capped; unknown keys are stripped.
 */

export const MAX_CONTEXT_SUMMARY_CHARS = 500;
export const MAX_TICKET_TITLE_CHARS = 200;
export const MAX_TICKET_DESCRIPTION_CHARS = 4000;

// --- get_my_tasks ----------------------------------------------------------

export const myTaskDraftSchema = z.object({
  issue_key: z.string(),
  date: z.string(),
  seconds: z.number().int().nonnegative(),
  status: z.enum(["draft", "approved", "synced", "dismissed"]),
});

export const myTasksResponseSchema = z.object({
  /** Local date the response covers, `YYYY-MM-DD`, in the user's timezone. */
  date: z.string(),
  /** Today's worklog drafts for the token owner. */
  drafts: z.array(myTaskDraftSchema),
  /** Issue keys seen in the owner's events today, most recent first. */
  recent_issue_keys: z.array(z.string()),
});
export type MyTasksResponse = z.infer<typeof myTasksResponseSchema>;

// --- create_ticket ---------------------------------------------------------

export const createTicketRequestSchema = z.object({
  /** Client-generated idempotency key, so a retried tool call never duplicates. */
  request_uuid: z.string().uuid(),
  title: z.string().trim().min(1).max(MAX_TICKET_TITLE_CHARS),
  description: z.string().max(MAX_TICKET_DESCRIPTION_CHARS).default(""),
  /** Jira project key, e.g. `ABC`. */
  project: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{1,9}$/, "must look like a project key, e.g. ABC"),
});
export type CreateTicketRequest = z.input<typeof createTicketRequestSchema>;

export const createTicketResponseSchema = z.object({
  id: z.string().uuid(),
  status: z.literal("draft"),
  /** True when `request_uuid` was already seen and the existing draft returned. */
  duplicate: z.boolean(),
});
export type CreateTicketResponse = z.infer<typeof createTicketResponseSchema>;

// Re-export for convenience so MCP tool input schemas stay aligned with events.
export { issueKeySchema };
