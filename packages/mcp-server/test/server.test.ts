import { describe, expect, it } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { eventSchema, type IngestEvent } from "@mnl-dev-telemetry/shared";
import { createServer, SERVER_INSTRUCTIONS, type McpDeps } from "../src/server";

function harness(over: Partial<McpDeps> = {}) {
  const emitted: IngestEvent[] = [];
  let n = 0;
  const deps: McpDeps = {
    emit: async (events) => {
      emitted.push(...events);
      return { loggedIn: true, sent: true };
    },
    client: () => ({
      getMyTasks: async () => ({
        date: "2026-12-02",
        drafts: [],
        recent_issue_keys: ["ABC-1"],
      }),
      createTicketDraft: async () => ({
        id: "11111111-1111-4111-8111-111111111111",
        status: "draft" as const,
        duplicate: false,
      }),
    }),
    repoContext: () => ({ repo: "my-repo", branch: "feat/ABC-123-thing" }),
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    now: () => new Date("2026-12-02T03:00:00.000Z"),
    ...over,
  };
  return { deps, emitted };
}

async function connect(deps: McpDeps) {
  const server = createServer(deps);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await server.connect(st);
  await client.connect(ct);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const text = (r: unknown) =>
  ((r as { content: Array<{ text: string }> }).content[0]?.text ?? "");

describe("mcp server", () => {
  it("exposes exactly the five spec tools and instructions", async () => {
    const { client, close } = await connect(harness().deps);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        ["create_ticket", "get_my_tasks", "log_context", "task_start", "task_stop"],
      );
      expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
      expect(SERVER_INSTRUCTIONS.length).toBeLessThan(4096);
    } finally {
      await close();
    }
  });

  it("marks the three always-needed tools as always-load, and leaves the rest deferred", async () => {
    const { client, close } = await connect(harness().deps);
    try {
      const { tools } = await client.listTools();
      const flagged = tools
        .filter((t) => (t._meta as Record<string, unknown> | undefined)?.["anthropic/alwaysLoad"] === true)
        .map((t) => t.name)
        .sort();
      expect(flagged).toEqual(["log_context", "task_start", "task_stop"]);
    } finally {
      await close();
    }
  });

  it("task_start emits a valid mcp task_start event with repo+branch", async () => {
    const h = harness();
    const { client, close } = await connect(h.deps);
    try {
      const r = await client.callTool({ name: "task_start", arguments: { issue_key: "ABC-123" } });
      expect(r.isError).toBeFalsy();
      expect(h.emitted).toHaveLength(1);
      const ev = eventSchema.parse(h.emitted[0]);
      expect(ev).toMatchObject({
        type: "task_start",
        source: "mcp",
        issue_key: "ABC-123",
        repo: "my-repo",
        branch: "feat/ABC-123-thing",
      });
    } finally {
      await close();
    }
  });

  it("rejects a malformed issue key without emitting", async () => {
    const h = harness();
    const { client, close } = await connect(h.deps);
    try {
      const r = await client.callTool({ name: "task_start", arguments: { issue_key: "nope" } });
      expect(r.isError).toBe(true);
      expect(h.emitted).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("task_stop and log_context carry the declared task's key", async () => {
    const h = harness({ repoContext: () => ({ repo: "r", branch: "main" }) });
    const { client, close } = await connect(h.deps);
    try {
      await client.callTool({ name: "task_start", arguments: { issue_key: "XYZ-9" } });
      await client.callTool({ name: "log_context", arguments: { summary: "Added retry handling" } });
      await client.callTool({ name: "task_stop", arguments: {} });
      const [, ctx, stop] = h.emitted.map((e) => eventSchema.parse(e));
      expect(ctx).toMatchObject({
        type: "tool_call",
        issue_key: "XYZ-9",
        metadata: { tool: "log_context", summary: "Added retry handling" },
      });
      expect(stop).toMatchObject({ type: "task_stop", issue_key: "XYZ-9" });
    } finally {
      await close();
    }
  });

  it("log_context refuses code blocks and file paths (privacy tripwire)", async () => {
    const h = harness();
    const { client, close } = await connect(h.deps);
    try {
      for (const summary of [
        "fixed it ```const a = 1```",
        "edited /Users/dev/secret-client/src/app.ts today",
      ]) {
        const r = await client.callTool({ name: "log_context", arguments: { summary } });
        expect(r.isError).toBe(true);
      }
      expect(h.emitted).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("reports honestly when delivery is in the background and when logged out", async () => {
    const queued = harness({ emit: async () => ({ loggedIn: true, sent: false }) });
    let c = await connect(queued.deps);
    try {
      const r = await c.client.callTool({ name: "task_start", arguments: { issue_key: "ABC-1" } });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toMatch(/syncing in the background/);
    } finally {
      await c.close();
    }

    const out = harness({ emit: async () => ({ loggedIn: false, sent: false }), client: () => null });
    c = await connect(out.deps);
    try {
      for (const name of ["task_start", "get_my_tasks"]) {
        const r = await c.client.callTool({ name, arguments: name === "task_start" ? { issue_key: "ABC-1" } : {} });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/Not logged in/);
      }
    } finally {
      await c.close();
    }
  });

  it("get_my_tasks returns own-day data; create_ticket only drafts", async () => {
    const { client, close } = await connect(harness().deps);
    try {
      const tasks = await client.callTool({ name: "get_my_tasks", arguments: {} });
      expect(JSON.parse(text(tasks)).recent_issue_keys).toEqual(["ABC-1"]);
      const t = await client.callTool({
        name: "create_ticket",
        arguments: { title: "Follow up", project: "ABC" },
      });
      expect(t.isError).toBeFalsy();
      expect(text(t)).toMatch(/must approve/);
    } finally {
      await close();
    }
  });
});
