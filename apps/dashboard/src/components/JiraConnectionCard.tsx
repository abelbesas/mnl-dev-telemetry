"use client";

import { useActionState } from "react";
import { useToastOnResult } from "@/components/Toaster";

export interface JiraActionState {
  ok?: boolean;
  message?: string;
}

export interface JiraConnectionView {
  siteUrl: string | null;
  label: string;
  accountId: string | null;
  status: "active" | "broken";
  statusReason: string | null;
  tempoEnabled: boolean;
  connectedAt: string;
}

/**
 * Settings card for the per-user Jira link (brief §6A). Shows the connected
 * site + account, a Disconnect button, and — when a token refresh has failed —
 * a "reconnect" prompt rather than letting syncs fail silently.
 */
export function JiraConnectionCard({
  connection,
  configured,
  encryptionReady,
  disconnectAction,
}: {
  connection: JiraConnectionView | null;
  configured: boolean;
  encryptionReady: boolean;
  disconnectAction: (
    state: JiraActionState,
    formData: FormData,
  ) => Promise<JiraActionState>;
}) {
  const [state, formAction, pending] = useActionState<JiraActionState, FormData>(
    disconnectAction,
    {},
  );
  useToastOnResult(state);

  if (!configured || !encryptionReady) {
    return (
      <div className="callout">
        <strong>Jira link unavailable.</strong>{" "}
        {!configured
          ? "Set JIRA_OAUTH_CLIENT_ID and JIRA_OAUTH_CLIENT_SECRET on the server."
          : "Set ENCRYPTION_KEY on the server. Credentials are never stored unencrypted."}
      </div>
    );
  }

  if (!connection) {
    return (
      <div>
        <p className="panel-note">
          Link your own Jira so worklogs are authored as you. The token is stored
          encrypted on the server.
        </p>
        <a className="btn" href="/api/jira/connect">
          Connect Jira
        </a>
      </div>
    );
  }

  const broken = connection.status === "broken";

  return (
    <div>
      {broken ? (
        <div className="callout warn" style={{ marginBottom: 12 }}>
          <strong>Reconnect needed.</strong>{" "}
          {connection.statusReason ?? "The stored Jira authorization is no longer valid."}
        </div>
      ) : null}

      <dl className="kv">
        <dt>Site</dt>
        <dd>
          {connection.siteUrl ? (
            <a href={connection.siteUrl} target="_blank" rel="noreferrer">
              {connection.label}
            </a>
          ) : (
            connection.label
          )}
        </dd>
        <dt>Jira account</dt>
        <dd className="mono">{connection.accountId ?? "—"}</dd>
        <dt>Status</dt>
        <dd>
          <span className={`badge ${broken ? "bad" : "good"}`}>
            {broken ? "reconnect" : "active"}
          </span>
        </dd>
        <dt>Tempo</dt>
        <dd>
          <span className={`badge ${connection.tempoEnabled ? "good" : ""}`}>
            {connection.tempoEnabled ? "token saved" : "no token"}
          </span>
        </dd>
        <dt>Connected</dt>
        <dd className="muted">{connection.connectedAt}</dd>
      </dl>

      <div className="row" style={{ marginTop: 16 }}>
        <a className="btn secondary" href="/api/jira/connect">
          {broken ? "Reconnect Jira" : "Re-link"}
        </a>
        <form action={formAction}>
          <button className="btn danger" type="submit" disabled={pending}>
            {pending ? "Disconnecting…" : "Disconnect"}
          </button>
        </form>
      </div>
    </div>
  );
}
