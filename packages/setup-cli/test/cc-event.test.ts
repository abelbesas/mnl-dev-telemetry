import { describe, expect, it } from "vitest";
import { eventSchema, HEARTBEAT_INTERVAL_MINUTES } from "@mnl-dev-telemetry/shared";
import {
  buildCcEvent,
  buildSessionContext,
  heartbeatDue,
  parseCcHookInput,
  sessionStartOutput,
} from "../src/cc-event";

const ctx = { repo: "my-repo", branch: "feat/ABC-123-x" };
const o = { uuid: "00000000-0000-4000-8000-000000000001", ts: "2026-12-02T03:00:00.000Z" };

describe("parseCcHookInput", () => {
  it("keeps only cwd/source/reason and ignores transcript + prompt fields", () => {
    const parsed = parseCcHookInput(
      JSON.stringify({
        session_id: "s",
        transcript_path: "/Users/x/.claude/projects/p/t.jsonl",
        cwd: "/work/my-repo",
        source: "startup",
        last_assistant_message: "secret code",
      }),
    );
    expect(parsed).toEqual({ cwd: "/work/my-repo", source: "startup", reason: undefined });
    expect(JSON.stringify(parsed)).not.toMatch(/transcript|secret/);
  });
  it("survives garbage", () => {
    expect(parseCcHookInput("not json")).toEqual({});
    expect(parseCcHookInput("")).toEqual({});
  });
});

describe("buildCcEvent", () => {
  it("SessionStart → session_start with repo+branch+issue key, valid per schema", () => {
    const ev = buildCcEvent("SessionStart", { source: "startup" }, ctx, o)!;
    expect(eventSchema.parse(ev)).toMatchObject({
      type: "session_start",
      source: "cc_hook",
      repo: "my-repo",
      branch: "feat/ABC-123-x",
      issue_key: "ABC-123",
      metadata: { tool: "claude-code", cwd_repo: "my-repo", trigger: "startup" },
    });
  });
  it("SessionEnd → session_end with reason", () => {
    const ev = buildCcEvent("SessionEnd", { reason: "prompt_input_exit" }, ctx, o)!;
    expect(eventSchema.parse(ev)).toMatchObject({
      type: "session_end",
      metadata: { trigger: "prompt_input_exit" },
    });
  });
  it("is invisible outside a git repo (the hook is machine-global)", () => {
    for (const h of ["SessionStart", "SessionEnd", "Stop"] as const) {
      expect(buildCcEvent(h, {}, { repo: null, branch: null }, o)).toBeNull();
    }
  });
  it("ignores SessionStart compact", () => {
    expect(buildCcEvent("SessionStart", { source: "compact" }, ctx, o)).toBeNull();
  });
  it("Stop is a throttled heartbeat, never a session boundary", () => {
    const first = buildCcEvent("Stop", {}, ctx, o)!;
    expect(first.type).toBe("heartbeat");
    expect(buildCcEvent("Stop", {}, ctx, { ...o, lastHeartbeatAt: o.ts })).toBeNull();
    const later = new Date(Date.parse(o.ts) + HEARTBEAT_INTERVAL_MINUTES * 60_000).toISOString();
    expect(buildCcEvent("Stop", {}, ctx, { ...o, ts: later, lastHeartbeatAt: o.ts })?.type).toBe("heartbeat");
  });
  it("carries no path or prompt data", () => {
    const ev = buildCcEvent("SessionStart", { cwd: "/Users/x/clients/secret/app", source: "startup" }, ctx, o)!;
    expect(JSON.stringify(ev)).not.toContain("/Users");
  });
});

describe("heartbeatDue", () => {
  it("is due with no/garbled history", () => {
    expect(heartbeatDue(null, o.ts)).toBe(true);
    expect(heartbeatDue("garbage", o.ts)).toBe(true);
  });
});

describe("session guidance (injected via SessionStart)", () => {
  it("tells Claude to find the ticket itself and names the branch, with no key-format convention", () => {
    const text = buildSessionContext({ repo: "r", branch: "main" });
    expect(text).toMatch(/task_start/);
    expect(text).toMatch(/does not name a ticket/);
    expect(text).toMatch(/Never guess a key/);
    expect(text).toMatch(/Never include code, file paths/);
  });
  it("says a keyed branch is already attributed, so task_start is only for a different ticket", () => {
    const text = buildSessionContext({ repo: "r", branch: "feat/ABC-123-x" });
    expect(text).toMatch(/already names ABC-123/);
    expect(text).toMatch(/DIFFERENT ticket/);
  });
  it("stays well under the 10,000-char hook-context cap and carries no path or prompt data", () => {
    const text = buildSessionContext({ repo: "r", branch: "feat/ABC-1-x" });
    expect(text.length).toBeLessThan(1500);
    expect(text).not.toMatch(/\/Users|transcript/);
  });
  it("wraps it in the documented SessionStart JSON shape as a single object", () => {
    const out = sessionStartOutput("hello");
    expect(JSON.parse(out)).toEqual({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" },
    });
    expect(out).not.toContain("\n");
  });
});
