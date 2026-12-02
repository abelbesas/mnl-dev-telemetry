import { describe, expect, it } from "vitest";
import {
  applyDeclaredTasks,
  clampedSecondsForSpan,
  friendlyAiTool,
  stitchUserEvents,
  type StitchEvent,
  type WorkingHours,
} from "@/lib/stitch";
import { wallTimeToUtc, zonedParts } from "@/lib/tz";

/**
 * Stitching is "the math that is the product" (spec §4.2). These are the Phase-4
 * acceptance checks encoded as tests: gap handling, explicit boundaries,
 * grouping, the AI flag, the working-hours clamp, and deterministic re-runs.
 */

const MANILA: WorkingHours = {
  tz: "Asia/Manila", // UTC+8, no DST → local H == UTC (H-8)
  workdayStart: "09:00",
  workdayEnd: "18:00",
};

let seq = 0;
function ev(
  overrides: Omit<Partial<StitchEvent>, "ts"> & { ts: string },
): StitchEvent {
  return {
    id: `e${seq++}`,
    type: "commit",
    source: "git_hook",
    issueKey: "DEV-1",
    repo: "acme",
    branch: "feature/DEV-1",
    aiCoAuthor: null,
    toolName: null,
    ...overrides,
    ts: new Date(overrides.ts),
  };
}

// --- Timezone primitives --------------------------------------------------

describe("tz helpers", () => {
  it("maps Manila wall-clock to UTC at +8", () => {
    // 2026-07-27 09:00 Manila == 01:00 UTC.
    expect(wallTimeToUtc(2026, 7, 27, 9, 0, "Asia/Manila").toISOString()).toBe(
      "2026-07-27T01:00:00.000Z",
    );
  });

  it("handles a DST zone correctly (New York, summer = -4)", () => {
    expect(
      wallTimeToUtc(2026, 7, 27, 9, 0, "America/New_York").toISOString(),
    ).toBe("2026-07-27T13:00:00.000Z");
  });

  it("reports weekday 1..7 Mon..Sun", () => {
    // 2026-07-27 is a Monday.
    expect(zonedParts(new Date("2026-07-27T05:00:00Z"), "Asia/Manila").weekday).toBe(1);
    // 2026-07-25 is a Saturday.
    expect(zonedParts(new Date("2026-07-25T05:00:00Z"), "Asia/Manila").weekday).toBe(6);
  });
});

// --- Working-hours clamp --------------------------------------------------

describe("clampedSecondsForSpan", () => {
  it("counts a span fully inside working hours in full", () => {
    // Mon 10:00–11:00 Manila == 02:00–03:00 UTC.
    const s = clampedSecondsForSpan(
      new Date("2026-07-27T02:00:00Z"),
      new Date("2026-07-27T03:00:00Z"),
      MANILA,
    );
    expect(s).toBe(3600);
  });

  it("clamps the pre-09:00 portion of a morning span", () => {
    // Mon 08:30–09:30 Manila == 00:30–01:30 UTC → only 09:00–09:30 counts.
    const s = clampedSecondsForSpan(
      new Date("2026-07-27T00:30:00Z"),
      new Date("2026-07-27T01:30:00Z"),
      MANILA,
    );
    expect(s).toBe(1800);
  });

  it("clamps the post-18:00 portion of an evening span", () => {
    // Mon 17:30–18:30 Manila == 09:30–10:30 UTC → only 17:30–18:00 counts.
    const s = clampedSecondsForSpan(
      new Date("2026-07-27T09:30:00Z"),
      new Date("2026-07-27T10:30:00Z"),
      MANILA,
    );
    expect(s).toBe(1800);
  });

  it("reports zero for an after-hours span", () => {
    // Mon 19:00–20:00 Manila == 11:00–12:00 UTC.
    const s = clampedSecondsForSpan(
      new Date("2026-07-27T11:00:00Z"),
      new Date("2026-07-27T12:00:00Z"),
      MANILA,
    );
    expect(s).toBe(0);
  });

  it("reports zero on a weekend", () => {
    // Sat 2026-07-25 10:00–11:00 Manila == 02:00–03:00 UTC.
    const s = clampedSecondsForSpan(
      new Date("2026-07-25T02:00:00Z"),
      new Date("2026-07-25T03:00:00Z"),
      MANILA,
    );
    expect(s).toBe(0);
  });

  it("sums working windows across a multi-day span, skipping the weekend", () => {
    // Fri 17:00 → Mon 10:00 Manila. Fri 17:00–18:00 = 1h; Sat/Sun = 0;
    // Mon 09:00–10:00 = 1h; total 2h.
    const s = clampedSecondsForSpan(
      new Date("2026-07-24T09:00:00Z"), // Fri 17:00 Manila
      new Date("2026-07-27T02:00:00Z"), // Mon 10:00 Manila
      MANILA,
    );
    expect(s).toBe(2 * 3600);
  });
});

// --- Gap handling & explicit boundaries -----------------------------------

describe("stitchUserEvents — session boundaries", () => {
  it("keeps events within the gap in one session and splits past it", () => {
    const events = [
      ev({ ts: "2026-07-27T02:00:00Z" }),
      ev({ ts: "2026-07-27T02:30:00Z" }), // +30m, within 45m gap
      ev({ ts: "2026-07-27T03:45:00Z" }), // +75m from prev, exceeds gap
    ];
    const sessions = stitchUserEvents(events, MANILA);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.eventCount).toBe(2);
    expect(sessions[0]!.rawSeconds).toBe(1800);
    expect(sessions[1]!.eventCount).toBe(1);
    expect(sessions[1]!.rawSeconds).toBe(0);
  });

  it("closes a session on an explicit session_end even within the gap", () => {
    const events = [
      ev({ ts: "2026-07-27T02:00:00Z" }),
      ev({ ts: "2026-07-27T02:10:00Z", type: "session_end", source: "cc_hook" }),
      ev({ ts: "2026-07-27T02:20:00Z" }), // 10m later — still a NEW session
    ];
    const sessions = stitchUserEvents(events, MANILA);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.eventCount).toBe(2); // includes the session_end
    expect(sessions[1]!.eventCount).toBe(1);
  });

  it("closes a session on task_stop", () => {
    const events = [
      ev({ ts: "2026-07-27T02:00:00Z", type: "task_start", source: "mcp" }),
      ev({ ts: "2026-07-27T02:15:00Z", type: "task_stop", source: "mcp" }),
      ev({ ts: "2026-07-27T02:20:00Z" }),
    ];
    const sessions = stitchUserEvents(events, MANILA);
    expect(sessions).toHaveLength(2);
  });
});

// --- Grouping -------------------------------------------------------------

describe("stitchUserEvents — grouping", () => {
  it("groups by issue key", () => {
    const events = [
      ev({ ts: "2026-07-27T02:00:00Z", issueKey: "DEV-1" }),
      ev({ ts: "2026-07-27T02:05:00Z", issueKey: "DEV-2", branch: "feature/DEV-2" }),
      ev({ ts: "2026-07-27T02:10:00Z", issueKey: "DEV-1" }),
    ];
    const sessions = stitchUserEvents(events, MANILA);
    expect(sessions).toHaveLength(2);
    const keys = sessions.map((s) => s.issueKey).sort();
    expect(keys).toEqual(["DEV-1", "DEV-2"]);
    expect(sessions.find((s) => s.issueKey === "DEV-1")!.eventCount).toBe(2);
  });

  it("falls back to repo+branch when there is no issue key", () => {
    const events = [
      ev({ ts: "2026-07-27T02:00:00Z", issueKey: null, branch: "main" }),
      ev({ ts: "2026-07-27T02:10:00Z", issueKey: null, branch: "main" }),
      ev({ ts: "2026-07-27T02:20:00Z", issueKey: null, branch: "spike" }),
    ];
    const sessions = stitchUserEvents(events, MANILA);
    expect(sessions).toHaveLength(2); // main (2 events) + spike (1 event)
    expect(sessions.every((s) => s.issueKey === null)).toBe(true);
    expect(sessions.map((s) => s.repo)).toEqual(["acme", "acme"]);
  });
});

// --- AI attribution -------------------------------------------------------

describe("stitchUserEvents — AI flag", () => {
  it("flags a session containing an mcp event", () => {
    const sessions = stitchUserEvents(
      [
        ev({ ts: "2026-07-27T02:00:00Z" }),
        ev({ ts: "2026-07-27T02:05:00Z", type: "tool_call", source: "mcp", toolName: "log_context" }),
      ],
      MANILA,
    );
    expect(sessions[0]!.aiAssisted).toBe(true);
    expect(sessions[0]!.aiTool).toBe("Claude Code");
  });

  it("flags a session from a cc_hook event", () => {
    const sessions = stitchUserEvents(
      [ev({ ts: "2026-07-27T02:00:00Z", type: "session_start", source: "cc_hook" })],
      MANILA,
    );
    expect(sessions[0]!.aiAssisted).toBe(true);
  });

  it("flags a commit carrying an AI co-author trailer", () => {
    const sessions = stitchUserEvents(
      [ev({ ts: "2026-07-27T02:00:00Z", aiCoAuthor: "Claude <noreply@anthropic.com>" })],
      MANILA,
    );
    expect(sessions[0]!.aiAssisted).toBe(true);
    expect(sessions[0]!.aiTool).toBe("Claude Code");
  });

  it("leaves a plain human session unflagged", () => {
    const sessions = stitchUserEvents(
      [
        ev({ ts: "2026-07-27T02:00:00Z" }),
        ev({ ts: "2026-07-27T02:05:00Z", type: "push", source: "git_hook" }),
      ],
      MANILA,
    );
    expect(sessions[0]!.aiAssisted).toBe(false);
    expect(sessions[0]!.aiTool).toBeNull();
  });

  it("normalises co-author trailers to friendly tool names", () => {
    expect(friendlyAiTool("Claude <noreply@anthropic.com>")).toBe("Claude Code");
    expect(friendlyAiTool("Copilot")).toBe("GitHub Copilot");
    expect(friendlyAiTool("Cursor Agent")).toBe("Cursor");
    expect(friendlyAiTool("some-bot")).toBe("Some-bot");
  });
});

// --- Determinism ----------------------------------------------------------

describe("stitchUserEvents — determinism", () => {
  it("produces identical sessions regardless of input order", () => {
    const base = [
      ev({ ts: "2026-07-27T02:00:00Z", issueKey: "DEV-1" }),
      ev({ ts: "2026-07-27T02:20:00Z", issueKey: "DEV-1", type: "tool_call", source: "mcp", toolName: "t" }),
      ev({ ts: "2026-07-27T04:00:00Z", issueKey: "DEV-2", branch: "feature/DEV-2" }),
      ev({ ts: "2026-07-27T04:10:00Z", issueKey: "DEV-2", branch: "feature/DEV-2" }),
      ev({ ts: "2026-07-27T06:00:00Z", issueKey: "DEV-1" }),
    ];
    const shuffled = [base[3], base[0], base[4], base[1], base[2]] as StitchEvent[];

    const a = stitchUserEvents(base, MANILA);
    const b = stitchUserEvents(shuffled, MANILA);
    expect(b).toEqual(a);
  });
});

describe("declared tasks (MCP task_start / task_stop)", () => {
  // Hook events on `main`: they only know the branch, so they carry no ticket.
  type Over = Omit<Partial<StitchEvent>, "ts">;
  const hook = (ts: string, type: StitchEvent["type"] = "heartbeat", over: Over = {}) =>
    ev({ ts, type, source: "cc_hook", issueKey: null, branch: "main", ...over });
  const start = (ts: string, key: string, over: Over = {}) =>
    ev({ ts, type: "task_start", source: "mcp", issueKey: key, branch: "main", ...over });
  const stop = (ts: string, over: Over = {}) =>
    ev({ ts, type: "task_stop", source: "mcp", issueKey: null, branch: "main", ...over });

  it("puts a whole chat on the declared ticket even though the hooks only saw `main`", () => {
    const sessions = stitchUserEvents(
      [
        hook("2026-07-27T02:00:00Z", "session_start"),
        start("2026-07-27T02:01:00Z", "MNLDT-13"),
        hook("2026-07-27T02:10:00Z"),
        hook("2026-07-27T02:25:00Z"),
        hook("2026-07-27T02:30:00Z", "session_end"),
      ],
      MANILA,
    );
    // The session_start came BEFORE the declaration, so it stays unkeyed; the
    // declared work after it is one session on MNLDT-13.
    const declared = sessions.find((s) => s.issueKey === "MNLDT-13")!;
    expect(declared.rawSeconds).toBe(29 * 60); // 02:01 → 02:30
    expect(declared.eventCount).toBe(4);
    expect(declared.aiAssisted).toBe(true);
  });

  it("leaves hook events unkeyed when nothing was declared (no regression)", () => {
    const sessions = stitchUserEvents(
      [hook("2026-07-27T02:00:00Z", "session_start"), hook("2026-07-27T02:20:00Z")],
      MANILA,
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.issueKey).toBeNull();
  });

  it("a declaration beats the branch-derived key, until task_stop", () => {
    const onBranch = (ts: string, type: StitchEvent["type"] = "heartbeat") =>
      hook(ts, type, { issueKey: "DEV-1", branch: "feature/DEV-1" });
    const sessions = stitchUserEvents(
      [
        onBranch("2026-07-27T02:00:00Z"),
        start("2026-07-27T02:05:00Z", "DEV-2", { branch: "feature/DEV-1" }),
        onBranch("2026-07-27T02:15:00Z"),
        stop("2026-07-27T02:25:00Z", { branch: "feature/DEV-1" }),
        onBranch("2026-07-27T02:35:00Z"),
      ],
      MANILA,
    );
    const byKey = Object.fromEntries(sessions.map((s) => [s.issueKey, s]));
    expect(byKey["DEV-2"]!.rawSeconds).toBe(20 * 60); // 02:05 → 02:25, stop included
    expect(byKey["DEV-1"]!.eventCount).toBe(2); // before the declaration and after the stop
  });

  it("a new task_start switches the active ticket", () => {
    const out = applyDeclaredTasks([
      start("2026-07-27T02:00:00Z", "A-1"),
      hook("2026-07-27T02:10:00Z"),
      start("2026-07-27T02:20:00Z", "B-2"),
      hook("2026-07-27T02:30:00Z"),
    ]);
    expect(out.map((e) => e.issueKey)).toEqual(["A-1", "A-1", "B-2", "B-2"]);
  });

  it("a stale declaration never claims later work (gap expiry)", () => {
    const out = applyDeclaredTasks([
      start("2026-07-27T02:00:00Z", "A-1"),
      hook("2026-07-27T02:10:00Z"), // within the gap: claimed
      hook("2026-07-27T04:00:00Z"), // 110 min later: not claimed
    ]);
    expect(out.map((e) => e.issueKey)).toEqual(["A-1", "A-1", null]);
  });

  it("activity keeps a declaration alive across what would otherwise be a gap", () => {
    // 40-minute steps: each is inside the 45-min gap of the PREVIOUS event.
    const out = applyDeclaredTasks([
      start("2026-07-27T02:00:00Z", "A-1"),
      hook("2026-07-27T02:40:00Z"),
      hook("2026-07-27T03:20:00Z"),
    ]);
    expect(out.map((e) => e.issueKey)).toEqual(["A-1", "A-1", "A-1"]);
  });

  it("does not leak across repos or branches", () => {
    const out = applyDeclaredTasks([
      start("2026-07-27T02:00:00Z", "A-1"),
      hook("2026-07-27T02:05:00Z", "heartbeat", { repo: "other" }),
      hook("2026-07-27T02:06:00Z", "heartbeat", { branch: "dev" }),
      hook("2026-07-27T02:07:00Z"),
    ]);
    expect(out.map((e) => e.issueKey)).toEqual(["A-1", null, null, "A-1"]);
  });

  it("is deterministic regardless of input order and never mutates its input", () => {
    const input = [
      hook("2026-07-27T02:10:00Z"),
      start("2026-07-27T02:00:00Z", "A-1"),
      hook("2026-07-27T02:20:00Z"),
    ];
    const snapshot = input.map((e) => e.issueKey);
    const forward = stitchUserEvents(input, MANILA);
    const reversed = stitchUserEvents([...input].reverse(), MANILA);
    expect(reversed).toEqual(forward);
    expect(input.map((e) => e.issueKey)).toEqual(snapshot);
  });
});
