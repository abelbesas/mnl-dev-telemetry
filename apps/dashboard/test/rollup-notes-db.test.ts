import "dotenv/config";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { events, taskSessions, users, worklogDrafts } from "@/db/schema";
import { runRollup } from "@/lib/rollup-run";

/**
 * The DB side of "log_context reaches the draft description": the runner must
 * pick up `log_context` tool_call events (and only those, only the user's own,
 * only mcp-sourced) and the rollup must stay idempotent. Skips if no DB.
 */
const EMAIL = "phase3-notes@test.local";
const OTHER = "phase3-notes-other@test.local";
let ready = false;
let userId = "";
let otherId = "";

const START = new Date("2026-08-05T02:00:00Z"); // 10:00 Manila, Wed

beforeAll(async () => {
  try {
    await getDb().execute("select 1");
    ready = true;
  } catch {
    return;
  }
  await cleanup();
  const db = getDb();
  const [u] = await db.insert(users).values({ email: EMAIL, name: "Notes", tz: "Asia/Manila" }).returning();
  const [o] = await db.insert(users).values({ email: OTHER, name: "Other", tz: "Asia/Manila" }).returning();
  userId = u!.id;
  otherId = o!.id;
  for (const id of [userId, otherId]) {
    await db.insert(taskSessions).values({
      userId: id, issueKey: "NOTE-1", startedAt: START,
      endedAt: new Date(START.getTime() + 3600_000),
      reportedSeconds: 3600, aiAssisted: true, aiTool: "Claude Code", eventCount: 3,
    });
  }
  const ev = (uid: string, n: number, over: Record<string, unknown>) => ({
    eventUuid: `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`,
    userId: uid, source: "mcp" as const, type: "tool_call" as const, issueKey: "NOTE-1",
    ts: new Date(START.getTime() + n * 60_000), metadata: { tool: "log_context", summary: `note ${n}` },
    ...over,
  });
  await db.insert(events).values([
    ev(userId, 1, {}),
    ev(userId, 2, {}),
    ev(userId, 3, { metadata: { tool: "task_start" } }), // not log_context
    ev(userId, 4, { source: "cc_hook" }), // wrong source
    ev(otherId, 5, { metadata: { tool: "log_context", summary: "someone else's note" } }),
  ]);
});
afterAll(async () => {
  if (ready) await cleanup();
});
async function cleanup() {
  const db = getDb();
  for (const email of [EMAIL, OTHER]) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (u) await db.delete(users).where(eq(users.id, u.id));
  }
}

describe("rollup picks up log_context notes (DB)", () => {
  it("adds only this user's mcp log_context summaries to the draft description", async (ctx) => {
    if (!ready) return ctx.skip();
    await runRollup({ userId });
    const [d] = await getDb().select().from(worklogDrafts).where(eq(worklogDrafts.userId, userId));
    expect(d!.description).toBe("NOTE-1 — 1 session, AI-assisted (Claude Code). Notes: note 1; note 2");
    expect(d!.description).not.toMatch(/someone else/);
  });

  it("is idempotent, and a new note refreshes an untouched draft", async (ctx) => {
    if (!ready) return ctx.skip();
    const again = await runRollup({ userId });
    expect(again.created + again.updated).toBe(0);

    await getDb().insert(events).values({
      eventUuid: "44444444-4444-4444-8444-000000000099", userId, source: "mcp", type: "tool_call",
      issueKey: "NOTE-1", ts: new Date(START.getTime() + 10 * 60_000),
      metadata: { tool: "log_context", summary: "note 99" },
    });
    const refreshed = await runRollup({ userId });
    expect(refreshed.updated).toBe(1);
    const [d] = await getDb().select().from(worklogDrafts).where(eq(worklogDrafts.userId, userId));
    expect(d!.description).toMatch(/Notes: note 1; note 2; note 99$/);
  });
});
