import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { events, ticketDrafts, users, worklogDrafts } from "@/db/schema";
import { createTicketDraft, getMyTasks, localDayBounds } from "@/lib/agent-api";

/**
 * Phase 3 acceptance for the agent-facing endpoints (spec §4.4 / §5):
 *   - get_my_tasks is OWN-data, CURRENT-day only — a property of the query.
 *   - create_ticket only ever creates a DRAFT, and is idempotent per request.
 */

describe("localDayBounds", () => {
  it("returns the user's local calendar day, not the UTC day", () => {
    // 2026-12-02 20:00 UTC is already 2026-12-03 04:00 in Manila (UTC+8).
    const { date, start, end } = localDayBounds(
      new Date("2026-12-02T20:00:00Z"),
      "Asia/Manila",
    );
    expect(date).toBe("2026-12-03");
    expect(start.toISOString()).toBe("2026-12-02T16:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-03T16:00:00.000Z");
  });
  it("handles a negative-offset timezone", () => {
    const { date } = localDayBounds(new Date("2026-12-02T03:00:00Z"), "America/New_York");
    expect(date).toBe("2026-12-01");
  });
});

const A = "phase3-a@test.local";
const B = "phase3-b@test.local";
let ready = false;
let userA = "";
let userB = "";

beforeAll(async () => {
  try {
    const db = getDb();
    await db.execute("select 1");
    // Skip (don't fail) until migration 0006 has been applied to this database.
    await db.select().from(ticketDrafts).limit(1);
    ready = true;
  } catch {
    return;
  }
  await cleanup();
  const db = getDb();
  const [a] = await db.insert(users).values({ email: A, name: "P3 A", tz: "Asia/Manila" }).returning();
  const [b] = await db.insert(users).values({ email: B, name: "P3 B", tz: "Asia/Manila" }).returning();
  userA = a!.id;
  userB = b!.id;
});

afterAll(async () => {
  if (ready) await cleanup();
});

async function cleanup() {
  const db = getDb();
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.email, [A, B]));
  // events/drafts/tickets cascade on user delete.
  if (rows.length) await db.delete(users).where(inArray(users.id, rows.map((r) => r.id)));
}

const NOW = new Date("2026-12-02T04:00:00Z"); // 12:00 Manila, Wed

describe("DB-backed agent API", () => {
  it("get_my_tasks returns only the caller's data for the current local day", async (ctx) => {
    if (!ready) return ctx.skip();
    const db = getDb();
    const ev = (userId: string, key: string, ts: string, n: number) => ({
      eventUuid: `00000000-0000-4000-8000-0000000000${n}`,
      userId,
      source: "mcp" as const,
      type: "task_start" as const,
      issueKey: key,
      ts: new Date(ts),
    });
    await db.insert(events).values([
      ev(userA, "MINE-1", "2026-12-02T03:00:00Z", 11), // today
      ev(userA, "OLD-1", "2026-12-01T03:00:00Z", 12), // yesterday: excluded
      ev(userB, "THEIRS-1", "2026-12-02T03:30:00Z", 13), // someone else: excluded
    ]);
    await db.insert(worklogDrafts).values([
      { userId: userA, issueKey: "MINE-1", date: "2026-12-02", seconds: 600 },
      { userId: userA, issueKey: "OLD-1", date: "2026-12-01", seconds: 600 },
      { userId: userB, issueKey: "THEIRS-1", date: "2026-12-02", seconds: 600 },
    ]);

    const mine = await getMyTasks(userA, NOW);
    expect(mine.date).toBe("2026-12-02");
    expect(mine.recent_issue_keys).toEqual(["MINE-1"]);
    expect(mine.drafts.map((d) => d.issue_key)).toEqual(["MINE-1"]);
    expect(JSON.stringify(mine)).not.toMatch(/THEIRS|OLD-1/);
  });

  it("create_ticket makes a draft, and a retried request_uuid returns the same one", async (ctx) => {
    if (!ready) return ctx.skip();
    const req = {
      request_uuid: "22222222-2222-4222-8222-222222222222",
      title: "Follow-up",
      project: "ABC",
    };
    const first = await createTicketDraft(userA, req);
    const again = await createTicketDraft(userA, req);
    expect(first.duplicate).toBe(false);
    expect(again).toEqual({ id: first.id, duplicate: true });

    const db = getDb();
    const rows = await db.select().from(ticketDrafts).where(eq(ticketDrafts.userId, userA));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("draft");

    // Same request_uuid from a different user is a different draft (scoped per user).
    const other = await createTicketDraft(userB, req);
    expect(other.duplicate).toBe(false);
    expect(other.id).not.toBe(first.id);
  });
});
