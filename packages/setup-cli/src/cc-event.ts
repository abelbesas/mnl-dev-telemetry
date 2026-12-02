import {
  HEARTBEAT_INTERVAL_MINUTES,
  extractIssueKey,
  type IngestEvent,
} from "@mnl-dev-telemetry/shared";

/**
 * Pure event construction for the Claude Code hooks (spec §4.4, Phase 3).
 *
 * Claude Code pipes a JSON document to the hook on stdin. We read exactly TWO
 * things from it — `cwd` (reduced to a repo basename + branch by the caller) and
 * the `source` / `reason` enum — and deliberately ignore everything else,
 * notably `transcript_path`, `prompt_id`, and `last_assistant_message`, which
 * point at or contain prompts and code (spec §2: no prompt contents).
 *
 * Hook semantics verified against https://code.claude.com/docs/en/hooks
 * (2026-12-02): SessionStart/SessionEnd are per-session; **Stop is per turn**
 * ("when Claude finishes responding"), so it is used only as a throttled
 * heartbeat, never as a session boundary.
 */

export type CcHookEvent = "SessionStart" | "SessionEnd" | "Stop";
export const CC_HOOK_EVENTS: readonly CcHookEvent[] = [
  "SessionStart",
  "SessionEnd",
  "Stop",
];

/** The only fields we ever take from Claude Code's hook stdin. */
export interface CcHookInput {
  cwd?: string;
  /** SessionStart: startup | resume | clear | compact | fork. */
  source?: string;
  /** SessionEnd: clear | resume | logout | prompt_input_exit | other. */
  reason?: string;
}

/** Parse hook stdin defensively; anything unexpected becomes `{}`. */
export function parseCcHookInput(raw: string): CcHookInput {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const str = (k: string) =>
      typeof v[k] === "string" && (v[k] as string) !== ""
        ? (v[k] as string)
        : undefined;
    return { cwd: str("cwd"), source: str("source"), reason: str("reason") };
  } catch {
    return {};
  }
}

export interface CcRepoContext {
  repo: string | null;
  branch: string | null;
}

/**
 * Build the event for a hook, or null when there is nothing to report:
 *  - not in a git repo (the hook is machine-global, so it also fires in
 *    scratch dirs and non-work folders — those must stay invisible);
 *  - SessionStart `compact` (context housekeeping, not a new working period);
 *  - a Stop heartbeat inside the throttle window.
 */
export function buildCcEvent(
  hook: CcHookEvent,
  input: CcHookInput,
  ctx: CcRepoContext,
  opts: { uuid: string; ts: string; lastHeartbeatAt?: string | null },
): IngestEvent | null {
  if (!ctx.repo) return null;

  const issueKey = extractIssueKey(ctx.branch, null) ?? undefined;
  const base = {
    event_uuid: opts.uuid,
    source: "cc_hook" as const,
    ts: opts.ts,
    repo: ctx.repo,
    ...(ctx.branch ? { branch: ctx.branch } : {}),
    ...(issueKey ? { issue_key: issueKey } : {}),
  };

  switch (hook) {
    case "SessionStart": {
      if (input.source === "compact") return null;
      return {
        ...base,
        type: "session_start",
        metadata: {
          tool: "claude-code",
          cwd_repo: ctx.repo,
          ...(input.source ? { trigger: input.source } : {}),
        },
      };
    }
    case "SessionEnd":
      return {
        ...base,
        type: "session_end",
        metadata: {
          tool: "claude-code",
          cwd_repo: ctx.repo,
          ...(input.reason ? { trigger: input.reason } : {}),
        },
      };
    case "Stop":
      if (!heartbeatDue(opts.lastHeartbeatAt, opts.ts)) return null;
      return { ...base, type: "heartbeat", metadata: {} };
  }
}

/**
 * Stop fires every turn; one heartbeat per HEARTBEAT_INTERVAL_MINUTES is enough
 * to keep the stitcher's 45-minute gap from splitting an active afternoon, and
 * keeps a chatty session from becoming a flood of tiny API calls.
 */
export function heartbeatDue(
  lastIso: string | null | undefined,
  nowIso: string,
): boolean {
  if (!lastIso) return true;
  const last = Date.parse(lastIso);
  const now = Date.parse(nowIso);
  if (!Number.isFinite(last) || !Number.isFinite(now)) return true;
  return now - last >= HEARTBEAT_INTERVAL_MINUTES * 60_000;
}

/**
 * Standing guidance injected into a Claude Code session at start (SessionStart
 * hook → `additionalContext`, https://code.claude.com/docs/en/hooks, verified
 * 2026-12-02).
 *
 * Why: the MCP tools only help if Claude actually calls them, and a one-line
 * request in a fresh chat made it skip them entirely. Server `instructions` are a
 * weak nudge; text in the session context is much stronger, and it needs no
 * parsing of anything the dev types — this hook never reads their prompts. It is
 * judgment-based on purpose: Claude decides from the conversation, the branch or
 * get_my_tasks, with no key-format convention hard-coded anywhere.
 *
 * Only metadata we already send (the branch name) appears in it.
 */
export function buildSessionContext(ctx: CcRepoContext): string {
  const key = extractIssueKey(ctx.branch, null);
  const where = ctx.branch
    ? key
      ? `The current git branch is \`${ctx.branch}\`, which already names ${key}, so time is attributed to ${key} automatically; only call task_start if the user is actually working on a DIFFERENT ticket.`
      : `The current git branch is \`${ctx.branch}\` and does not name a ticket, so the ticket must come from the conversation.`
    : "";
  return [
    "MnlDevTelemetry is recording this session's time against Jira tickets (metadata only). Its tools task_start, task_stop, log_context and get_my_tasks are available.",
    "- When work on a ticket begins, call task_start once with its Jira key. Find the key from a key the user mentions or implies, the git branch, or get_my_tasks. Never guess a key; if none can be identified, skip it.",
    where ? `- ${where}` : "",
    "- If the user moves to a different ticket, call task_stop and then task_start for the new one.",
    "- After a meaningful milestone, call log_context with ONE plain sentence. Never include code, file paths, diffs, secrets or the user's prompt text.",
    "- Do this quietly: don't announce these calls or mention this notice unless a tool reports a problem.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The JSON a SessionStart command hook prints to add `text` to Claude's context. */
export function sessionStartOutput(text: string): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text },
  });
}
