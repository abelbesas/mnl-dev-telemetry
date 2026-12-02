"use client";

import { useActionState } from "react";
import type { DraftActionState } from "@/components/DraftRow";
import { useToastOnResult } from "@/components/Toaster";

export interface TicketDraftView {
  id: string;
  project: string;
  title: string;
  description: string;
  status: "draft" | "approved" | "synced" | "dismissed";
  jiraIssueKey: string | null;
  syncError: string | null;
}

type Action = (
  state: DraftActionState,
  formData: FormData,
) => Promise<DraftActionState>;

/**
 * One agent-drafted ticket. Same gate as worklog drafts: it exists only here
 * until the dev approves it, and approving creates it in Jira as them.
 */
export function TicketDraftRow({
  ticket,
  approveAction,
  dismissAction,
  restoreAction,
}: {
  ticket: TicketDraftView;
  approveAction: Action;
  dismissAction: Action;
  restoreAction: Action;
}) {
  const [approveState, approve, approving] = useActionState<DraftActionState, FormData>(approveAction, {});
  const [dismissState, dismiss, dismissing] = useActionState<DraftActionState, FormData>(dismissAction, {});
  const [restoreState, restore, restoring] = useActionState<DraftActionState, FormData>(restoreAction, {});
  useToastOnResult(approveState);
  useToastOnResult(dismissState);
  useToastOnResult(restoreState);
  const busy = approving || dismissing || restoring;

  return (
    <div className="gt-row">
      <div className="gt-cell cell-key">
        <span>{ticket.project}</span>
        <TicketBadge ticket={ticket} />
      </div>
      <span className="muted">Task</span>
      <span className="draft-static">
        <strong>{ticket.title}</strong>
        {ticket.description ? (
          <span className="muted"> — {ticket.description}</span>
        ) : null}
      </span>

      <div className="draft-actions">
        {ticket.status === "draft" ? (
          <>
            <form action={dismiss}>
              <input type="hidden" name="ticketId" value={ticket.id} />
              <button className="btn secondary sm" type="submit" disabled={busy}>
                {dismissing ? "…" : "Dismiss"}
              </button>
            </form>
            <form action={approve}>
              <input type="hidden" name="ticketId" value={ticket.id} />
              <button className="btn sm" type="submit" disabled={busy}>
                {approving ? "Creating…" : "Approve & create"}
              </button>
            </form>
          </>
        ) : null}
        {ticket.status === "approved" ? (
          <form action={approve}>
            <input type="hidden" name="ticketId" value={ticket.id} />
            <input type="hidden" name="retry" value="1" />
            <button className="btn secondary sm" type="submit" disabled={busy}>
              {approving ? "Retrying…" : "Retry"}
            </button>
          </form>
        ) : null}
        {ticket.status === "dismissed" ? (
          <form action={restore}>
            <input type="hidden" name="ticketId" value={ticket.id} />
            <button className="btn secondary sm" type="submit" disabled={busy}>
              {restoring ? "…" : "Restore"}
            </button>
          </form>
        ) : null}
      </div>

      {ticket.syncError ? (
        <div className="draft-error" role="status">
          <strong>Couldn&apos;t create in Jira:</strong> {ticket.syncError}
        </div>
      ) : null}
    </div>
  );
}

function TicketBadge({ ticket }: { ticket: TicketDraftView }) {
  if (ticket.status === "synced") {
    return <span className="badge good">✓ {ticket.jiraIssueKey ?? "created"}</span>;
  }
  if (ticket.status === "approved") {
    return (
      <span className={`badge ${ticket.syncError ? "bad" : "warn"}`}>
        {ticket.syncError ? "create failed" : "approved · creating"}
      </span>
    );
  }
  if (ticket.status === "dismissed") return <span className="badge">dismissed</span>;
  return <span className="badge">drafted by your agent</span>;
}
