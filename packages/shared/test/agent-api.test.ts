import { describe, expect, it } from "vitest";
import {
  createTicketRequestSchema,
  eventSchema,
  myTasksResponseSchema,
} from "../src";

const base = {
  event_uuid: "00000000-0000-4000-8000-000000000001",
  source: "mcp",
  ts: "2026-12-02T03:00:00.000Z",
};

describe("log_context rides on tool_call", () => {
  it("accepts a capped summary", () => {
    const ev = eventSchema.parse({
      ...base,
      type: "tool_call",
      metadata: { tool: "log_context", summary: "Added retry handling" },
    });
    expect(ev.metadata).toMatchObject({ summary: "Added retry handling" });
  });
  it("rejects an oversized summary", () => {
    expect(
      eventSchema.safeParse({
        ...base,
        type: "tool_call",
        metadata: { tool: "log_context", summary: "x".repeat(501) },
      }).success,
    ).toBe(false);
  });
  it("still strips unknown keys such as a file path", () => {
    const ev = eventSchema.parse({
      ...base,
      type: "tool_call",
      metadata: { tool: "log_context", file_path: "/Users/x/secret.ts" },
    });
    expect(JSON.stringify(ev)).not.toContain("secret");
  });
});

describe("session metadata trigger", () => {
  it("is accepted on cc_hook session events", () => {
    expect(
      eventSchema.safeParse({
        ...base,
        source: "cc_hook",
        type: "session_start",
        metadata: { tool: "claude-code", trigger: "startup" },
      }).success,
    ).toBe(true);
  });
});

describe("create_ticket request", () => {
  const ok = { request_uuid: "11111111-1111-4111-8111-111111111111", title: "T", project: "ABC" };
  it("defaults description and validates the project key", () => {
    expect(createTicketRequestSchema.parse(ok).description).toBe("");
    expect(createTicketRequestSchema.safeParse({ ...ok, project: "abc" }).success).toBe(false);
    expect(createTicketRequestSchema.safeParse({ ...ok, title: "  " }).success).toBe(false);
  });
});

describe("my-tasks response", () => {
  it("round-trips", () => {
    const v = { date: "2026-12-02", drafts: [], recent_issue_keys: ["ABC-1"] };
    expect(myTasksResponseSchema.parse(v)).toEqual(v);
  });
});
