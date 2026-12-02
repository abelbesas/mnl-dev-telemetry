import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { ticketDrafts, type TicketDraftRow } from "@/db/schema";
import { JiraClient, oauthTransport } from "@/lib/jira/client";
import { getCredentials, NoConnectionError } from "@/lib/jira/connection";
import { recordAudit } from "@/lib/queries";

/**
 * Draft tickets created by an agent through the MCP `create_ticket` tool (spec
 * §4.4). Same human-gate pattern as worklog drafts: nothing reaches Jira until
 * the dev approves it here, and then it is created AS THE DEV via their own
 * OAuth link (the agent never holds Jira credentials — constraint 3).
 *
 * Own-data is enforced in the queries, not the UI: every read filters on
 * `user_id` and every mutation matches `id AND user_id`, so guessing another
 * user's draft id changes zero rows (spec §2.6).
 *
 * `pushTicketDraft` never throws for an outbound failure; the error is stored on
 * the row, mirroring `syncDraft` (brief §9).
 */

export type TicketStatus = "draft" | "approved" | "synced" | "dismissed";

export interface TicketActionResult {
  ok: boolean;
  message: string;
  draft?: TicketDraftRow;
}

/** The slice of JiraClient the push needs — lets tests inject a fake. */
export interface TicketCreator {
  createIssue(input: {
    projectKey: string;
    issueType: string;
    summary: string;
    description?: string;
    labels?: string[];
  }): Promise<{ key: string }>;
}

export const TICKET_ISSUE_TYPE = "Task";
export const TICKET_LABEL = "mnl-dev-telemetry";

export async function getUserTicketDrafts(
  userId: string,
  statuses: TicketStatus[] = ["draft", "approved"],
): Promise<TicketDraftRow[]> {
  return getDb()
    .select()
    .from(ticketDrafts)
    .where(
      and(eq(ticketDrafts.userId, userId), inArray(ticketDrafts.status, statuses)),
    )
    .orderBy(desc(ticketDrafts.createdAt), asc(ticketDrafts.title));
}

export async function getUserTicketDraft(
  userId: string,
  id: string,
): Promise<TicketDraftRow | null> {
  const [row] = await getDb()
    .select()
    .from(ticketDrafts)
    .where(and(eq(ticketDrafts.id, id), eq(ticketDrafts.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** draft → approved. Only an untouched draft can be approved. */
export async function approveTicketDraft(
  userId: string,
  id: string,
): Promise<TicketActionResult> {
  const [row] = await getDb()
    .update(ticketDrafts)
    .set({ status: "approved", approvedAt: new Date(), syncError: null })
    .where(
      and(
        eq(ticketDrafts.id, id),
        eq(ticketDrafts.userId, userId),
        eq(ticketDrafts.status, "draft"),
      ),
    )
    .returning();
  if (!row) return { ok: false, message: "That ticket draft can't be approved." };
  await recordAudit(userId, "ticket.approve", id, { project: row.project });
  return { ok: true, message: "Approved.", draft: row };
}

/** draft → dismissed. Approved/synced tickets can't be dismissed. */
export async function dismissTicketDraft(
  userId: string,
  id: string,
): Promise<TicketActionResult> {
  const [row] = await getDb()
    .update(ticketDrafts)
    .set({ status: "dismissed" })
    .where(
      and(
        eq(ticketDrafts.id, id),
        eq(ticketDrafts.userId, userId),
        eq(ticketDrafts.status, "draft"),
      ),
    )
    .returning();
  if (!row) return { ok: false, message: "That ticket draft can't be dismissed." };
  await recordAudit(userId, "ticket.dismiss", id, {});
  return { ok: true, message: "Dismissed." };
}

/** dismissed → draft (undo). */
export async function restoreTicketDraft(
  userId: string,
  id: string,
): Promise<TicketActionResult> {
  const [row] = await getDb()
    .update(ticketDrafts)
    .set({ status: "draft" })
    .where(
      and(
        eq(ticketDrafts.id, id),
        eq(ticketDrafts.userId, userId),
        eq(ticketDrafts.status, "dismissed"),
      ),
    )
    .returning();
  return row
    ? { ok: true, message: "Restored.", draft: row }
    : { ok: false, message: "That ticket draft can't be restored." };
}

/** Pure mapping from a stored draft to the Jira create-issue input. */
export function buildIssueInput(draft: Pick<TicketDraftRow, "id" | "title" | "description" | "project">) {
  return {
    projectKey: draft.project,
    issueType: TICKET_ISSUE_TYPE,
    summary: draft.title,
    ...(draft.description ? { description: draft.description } : {}),
    // Provenance: lets a human (or a later dedupe) find tickets we created.
    labels: [TICKET_LABEL, `${TICKET_LABEL}-draft-${draft.id.slice(0, 8)}`],
  };
}

export interface TicketPushOutcome {
  status: "synced" | "skipped" | "failed";
  message: string;
  issueKey?: string;
}

/**
 * Create the approved draft in Jira as the dev. Never throws.
 *
 * Only `approved` rows push; a `synced` row is a no-op (so a double-click or a
 * retry can't create a second ticket). Known limitation: Jira has no idempotency
 * key, so if Jira accepts the ticket but our follow-up DB write fails, a retry
 * would create a duplicate — the provenance label makes that findable.
 */
export async function pushTicketDraft(
  userId: string,
  draft: TicketDraftRow,
  creator?: TicketCreator,
): Promise<TicketPushOutcome> {
  if (draft.status === "synced") {
    return {
      status: "skipped",
      message: `Already created as ${draft.jiraIssueKey ?? "a Jira ticket"}.`,
      issueKey: draft.jiraIssueKey ?? undefined,
    };
  }
  if (draft.status !== "approved") {
    return { status: "skipped", message: `Not approved (status: ${draft.status}).` };
  }

  const fail = async (message: string): Promise<TicketPushOutcome> => {
    await getDb()
      .update(ticketDrafts)
      .set({ syncError: message.slice(0, 500) })
      .where(and(eq(ticketDrafts.id, draft.id), eq(ticketDrafts.userId, userId)));
    return { status: "failed", message };
  };

  let client: TicketCreator;
  try {
    if (creator) {
      client = creator;
    } else {
      const creds = await getCredentials(userId);
      client = new JiraClient(
        oauthTransport(creds.accessToken, creds.cloudId, creds.siteUrl),
      );
    }
  } catch (err) {
    return fail(
      err instanceof NoConnectionError || err instanceof Error
        ? err.message
        : "Jira is not connected. Link it in Settings.",
    );
  }

  let issueKey: string;
  try {
    issueKey = (await client.createIssue(buildIssueInput(draft))).key;
  } catch (err) {
    return fail(
      err instanceof Error ? err.message : "Jira rejected the ticket.",
    );
  }

  await getDb()
    .update(ticketDrafts)
    .set({
      status: "synced",
      syncedAt: new Date(),
      jiraIssueKey: issueKey,
      syncError: null,
    })
    .where(and(eq(ticketDrafts.id, draft.id), eq(ticketDrafts.userId, userId)));
  await recordAudit(userId, "ticket.create", draft.id, {
    project: draft.project,
    issueKey,
  });
  return { status: "synced", message: `Created ${issueKey} in Jira.`, issueKey };
}
