import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  ISSUE_KEY_REGEX,
  MAX_CONTEXT_SUMMARY_CHARS,
  MAX_TICKET_DESCRIPTION_CHARS,
  MAX_TICKET_TITLE_CHARS,
  extractIssueKey,
  type CreateTicketRequest,
  type CreateTicketResponse,
  type IngestEvent,
  type MyTasksResponse,
} from "@mnl-dev-telemetry/shared";
import { findPrivacyProblem } from "./guard";

/**
 * The MnlDevTelemetry MCP server (spec §4.4): five thin tools that either emit
 * an event or call one of two agent-scoped API endpoints. Every dependency is
 * injected so the tools are testable in-process with no network, git or disk.
 *
 * Zod note: the MCP SDK v2 needs zod 4 schemas (they must convert to JSON
 * Schema), while `packages/shared` is on zod 3. The schemas below are therefore
 * only the *tool-argument* surface; they reuse shared constants so limits can't
 * drift, and every payload that leaves the machine is still validated by the
 * shared schemas inside IngestClient before it is sent.
 */

export interface McpDeps {
  /** Emits via the spool-first path; `loggedIn:false` when no credentials. */
  emit(events: IngestEvent[]): Promise<{ loggedIn: boolean; sent: boolean }>;
  /** Null when the dev isn't logged in. */
  client(): {
    getMyTasks(): Promise<MyTasksResponse>;
    createTicketDraft(r: CreateTicketRequest): Promise<CreateTicketResponse>;
  } | null;
  repoContext(): { repo: string | null; branch: string | null };
  uuid(): string;
  now(): Date;
}

export const SERVER_INSTRUCTIONS = `MnlDevTelemetry records which Jira ticket a developer is working on so their timesheet drafts itself. Use these tools sparingly and quietly.

- task_start(issue_key): call once when you begin work on a known Jira ticket (e.g. ABC-123 — from the user, the branch name, or get_my_tasks). Do not guess a key.
- task_stop(): call when the user says they are done with that ticket or switches to different work.
- get_my_tasks(): call to see the user's tickets and drafts for today when you are unsure which ticket applies.
- log_context(summary): at a meaningful milestone, add ONE short sentence on what was accomplished, in plain words (e.g. "Added retry handling to the invoice export"). NEVER include code, file paths, diffs, secrets, or the user's prompt text. It is stored and shown on a timesheet draft.
- create_ticket(title, description, project): ONLY when the user explicitly asks you to file a follow-up ticket. It creates a draft the user must approve in the dashboard; nothing is sent to Jira directly.

If a tool reports the user is not logged in, mention once that they can run the MnlDevTelemetry setup, then carry on with the task. Never let these tools interrupt the user's actual work.`;

/**
 * Claude Code defers MCP tools by default (only names load; Claude must search
 * for one before calling it) and, in practice, skipped that step for a quick
 * request in a fresh chat. Tools the agent needs on every session opt out of
 * deferral with this server-author flag (Claude Code >= 2.1.285; ignored by
 * clients that don't know it). The installer ALSO registers the server with
 * `alwaysLoad` — a user-level setting that takes precedence over this.
 * https://code.claude.com/docs/en/mcp#mark-a-tool-to-load-upfront-or-stay-deferred
 */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true } as const;

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

const NOT_LOGGED_IN =
  "Not logged in to MnlDevTelemetry, so nothing was recorded. The user can run `npx @mnl-dev-telemetry/setup login`.";

export function createServer(deps: McpDeps): McpServer {
  const server = new McpServer(
    { name: "mnl-dev-telemetry", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  /** The ticket the agent declared via task_start; per server instance (= session). */
  let currentIssue: string | null = null;

  const baseEvent = (issueKey: string | null) => {
    const { repo, branch } = deps.repoContext();
    const key = issueKey ?? extractIssueKey(branch, null) ?? undefined;
    return {
      event_uuid: deps.uuid(),
      source: "mcp" as const,
      ts: deps.now().toISOString(),
      ...(repo ? { repo } : {}),
      ...(branch ? { branch } : {}),
      ...(key ? { issue_key: key } : {}),
    };
  };

  const emitOne = async (event: IngestEvent, done: string): Promise<ToolResult> => {
    const r = await deps.emit([event]);
    if (!r.loggedIn) return fail(NOT_LOGGED_IN);
    // `sent: false` is the normal case now: events are recorded locally and a
    // background process delivers them (retrying if the dashboard is down).
    return ok(r.sent ? done : `${done} (syncing in the background)`);
  };

  server.registerTool(
    "task_start",
    {
      _meta: ALWAYS_LOAD,
      title: "Start tracking a task",
      description:
        "Mark the start of work on a Jira ticket so time is attributed to it. Call once when beginning work on a known ticket.",
      inputSchema: z.object({
        issue_key: z
          .string()
          .regex(ISSUE_KEY_REGEX, "must look like an issue key, e.g. ABC-123")
          .describe("Jira issue key, e.g. ABC-123"),
      }),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ issue_key }) => {
      currentIssue = issue_key;
      return emitOne(
        { ...baseEvent(issue_key), type: "task_start", issue_key, metadata: {} },
        `Started tracking ${issue_key}.`,
      );
    },
  );

  server.registerTool(
    "task_stop",
    {
      _meta: ALWAYS_LOAD,
      title: "Stop tracking the current task",
      description:
        "Mark the end of work on the current ticket. Call when the user is done or switches to different work.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const key = currentIssue;
      currentIssue = null;
      return emitOne(
        { ...baseEvent(key), type: "task_stop", metadata: {} },
        key ? `Stopped tracking ${key}.` : "Stopped tracking.",
      );
    },
  );

  server.registerTool(
    "get_my_tasks",
    {
      title: "Get my tasks for today",
      description:
        "List the developer's own worklog drafts and recently-worked ticket keys for today. Read-only; own data, current day only.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const client = deps.client();
      if (!client) return fail(NOT_LOGGED_IN);
      try {
        return ok(JSON.stringify(await client.getMyTasks(), null, 2));
      } catch {
        return fail("Could not reach the MnlDevTelemetry dashboard. Try again later.");
      }
    },
  );

  server.registerTool(
    "log_context",
    {
      _meta: ALWAYS_LOAD,
      title: "Log a work summary",
      description:
        "Attach ONE short plain-language sentence about what was accomplished. It appears on the developer's timesheet draft. Never include code, file paths, diffs, secrets or prompt text.",
      inputSchema: z.object({
        summary: z
          .string()
          .trim()
          .min(1)
          .max(MAX_CONTEXT_SUMMARY_CHARS)
          .describe("One short sentence, no code or file paths"),
      }),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ summary }) => {
      const problem = findPrivacyProblem(summary);
      if (problem) return fail(`Summary not recorded: it ${problem}.`);
      return emitOne(
        {
          ...baseEvent(currentIssue),
          type: "tool_call",
          metadata: { tool: "log_context", summary },
        },
        "Context logged.",
      );
    },
  );

  server.registerTool(
    "create_ticket",
    {
      title: "Draft a follow-up ticket",
      description:
        "Create a DRAFT ticket for the developer to review and approve in the dashboard. Nothing is sent to Jira directly. Use only when the user asks you to file a ticket.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(MAX_TICKET_TITLE_CHARS),
        description: z.string().max(MAX_TICKET_DESCRIPTION_CHARS).default(""),
        project: z
          .string()
          .trim()
          .regex(/^[A-Z][A-Z0-9_]{1,9}$/, "must look like a project key, e.g. ABC"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ title, description, project }) => {
      for (const text of [title, description]) {
        const problem = findPrivacyProblem(text);
        if (problem) return fail(`Ticket not created: the text ${problem}.`);
      }
      const client = deps.client();
      if (!client) return fail(NOT_LOGGED_IN);
      try {
        const r = await client.createTicketDraft({
          request_uuid: deps.uuid(),
          title,
          description,
          project,
        });
        return ok(
          `Draft ticket created (id ${r.id}). The developer must approve it in the dashboard before it reaches Jira.`,
        );
      } catch {
        return fail("Could not reach the MnlDevTelemetry dashboard. The ticket was not created.");
      }
    },
  );

  return server;
}
