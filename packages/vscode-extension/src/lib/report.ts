import {
  HEARTBEAT_IDLE_MINUTES,
  HEARTBEAT_INTERVAL_MINUTES,
} from "@telemnl/shared";
import type { TeleMNLStatus } from "@telemnl/setup";
import {
  formatClaudeIntegration,
  formatLastSend,
  issueKeyForRepo,
  type RepoContext,
} from "./presentation";
import type { SetupState } from "./state";
import { normalizeDashboardUrl } from "./urls";

/**
 * Plain-text status report for the TeleMNL output channel — the editor
 * equivalent of `telemnl-setup status`, built from the same `getStatus()` data.
 * Pure so its content is testable.
 */
export function statusReportLines(input: {
  state: SetupState;
  status: TeleMNLStatus;
  dashboardUrl: string;
  repo: RepoContext | null;
  now: Date;
  /** Whether the heartbeat timer is currently ticking. */
  heartbeatRunning?: boolean;
}): string[] {
  const { status } = input;
  const issueKey = issueKeyForRepo(input.repo);
  const lines = [
    "TeleMNL status",
    `  state:            ${input.state}`,
    `  home:             ${status.home}`,
    `  logged in:        ${status.credentials ? "yes" : "no"}`,
  ];

  if (status.credentials) {
    lines.push(
      `  dashboard URL:    ${status.credentials.baseUrl}`,
      `  token label:      ${status.credentials.label ?? "(none)"}`,
      `  token issued:     ${status.credentials.issuedAt ?? "(unknown)"}`,
    );
  }

  lines.push(
    `  core.hooksPath:   ${status.hooksPath ?? "(unset)"}${
      status.hooksPathIsOurs ? " ← TeleMNL" : ""
    }`,
  );
  if (status.chainedHooksPath) {
    lines.push(`  chained path:     ${status.chainedHooksPath}`);
  }
  lines.push(
    `  hooks installed:  ${status.hooks.length ? status.hooks.join(", ") : "(none)"}`,
    `  spooled events:   ${status.spoolCount}`,
    `  ${formatLastSend(status.lastSend, input.now, { markdown: false })}`,
    ...formatClaudeIntegration(status, input.now, { markdown: false }).map((l) => `  ${l}`),
    `  setting URL:      ${normalizeDashboardUrl(input.dashboardUrl)}`,
    `  heartbeat:        ${
      input.heartbeatRunning
        ? `on, every ${HEARTBEAT_INTERVAL_MINUTES} min while editing, stops after ${HEARTBEAT_IDLE_MINUTES} min idle`
        : "off"
    }`,
    `  this window:      ${
      input.repo?.branch
        ? `${input.repo.name ?? "(repo)"} on ${input.repo.branch}${
            issueKey ? ` → ${issueKey}` : " (no issue key in branch name)"
          }`
        : "(no git repository)"
    }`,
  );

  return lines;
}
