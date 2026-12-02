import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { ticketDrafts, users } from "@/db/schema";
import { createTicketDraft } from "@/lib/agent-api";
import {
  approveTicketDraft,
  buildIssueInput,
  dismissTicketDraft,
  getUserTicketDraft,
  getUserTicketDrafts,
  pushTicketDraft,
  restoreTicketDraft,
  type TicketCreator,
} from "@/lib/tickets";

describe("buildIssueInput", () => {
  it("maps a draft to a Jira create-issue payload with provenance labels", () => {
    const input = buildIssueInput({
      id: "abcdef12-0000-4000-8000-000000000000",
      title: "Retry the export",
      description: "Flaky on large accounts",
      project: "ABC",
    });
    expect(input).toEqual({
      projectKey: "ABC",
      issueType: "Task",
      summary: "Retry the export",
      description: "Flaky on large accounts",
      labels: ["mnl-dev-telemetry", "mnl-dev-telemetry-draft-abcdef12"],
    });
  });
  it("omits an empty description", () => {
    expect(
      "description" in buildIssueInput({ id: "x".repeat(36), title: "T", description: "", project: "ABC" }),
    ).toBe(false);
  });
});

/**
 * DB-backed acceptance for the ticket gate: own-data only, only drafts can be
 * approved, nothing is created in Jira before approval, and a retry never makes
 * a second ticket. Skips until migration 0007 is applied to the connected DB.
 */
const A = "phase3-tk-a@test.local";
const B = "phase3-tk-b@test.local";
let ready = false;
let userA = "";
let userB = "";

beforeAll(async () => {
  try {
    const db = getDb();
    await db.select({ k: ticketDrafts.jiraIssueKey }).from(ticketDrafts).limit(1);
    ready = true;
  } catch {
    return;
  }
  await cleanup();
  const db = getDb();
  const [a] = await db.insert(users).values({ email: A, name: "TK A" }).returning();
  const [b] = await db.insert(users).values({ email: B, name: "TK B" }).returning();
  userA = a!.id;
  userB = b!.id;
});
afterAll(async () => {
  if (ready) await cleanup();
});
async function cleanup() {
  const db = getDb();
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.email, [A, B]));
  if (rows.length) await db.delete(users).where(inArray(users.id, rows.map((r) => r.id)));
}

let n = 0;
async function draftFor(userId: string) {
  n++;
  const { id } = await createTicketDraft(userId, {
    request_uuid: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`,
    title: `T${n}`,
    project: "ABC",
  });
  return id;
}
const creator = (calls: unknown[], key = "ABC-9"): TicketCreator => ({
  createIssue: async (input) => {
    calls.push(input);
    return { key };
  },
});

describe("ticket draft gate (DB)", () => {
  it("a user cannot read, approve, dismiss or restore another user's ticket", async (ctx) => {
    if (!ready) return ctx.skip();
    const id = await draftFor(userA);
    expect(await getUserTicketDraft(userB, id)).toBeNull();
    expect((await getUserTicketDrafts(userB)).map((t) => t.id)).not.toContain(id);
    expect((await approveTicketDraft(userB, id)).ok).toBe(false);
    expect((await dismissTicketDraft(userB, id)).ok).toBe(false);
    expect((await restoreTicketDraft(userB, id)).ok).toBe(false);
    expect((await getUserTicketDraft(userA, id))!.status).toBe("draft");
  });

  it("nothing is created in Jira before approval; approval then push creates exactly one", async (ctx) => {
    if (!ready) return ctx.skip();
    const id = await draftFor(userA);
    const calls: unknown[] = [];
    const draft = (await getUserTicketDraft(userA, id))!;

    // Still a draft: pushing is refused, Jira untouched.
    expect((await pushTicketDraft(userA, draft, creator(calls))).status).toBe("skipped");
    expect(calls).toHaveLength(0);

    const approved = await approveTicketDraft(userA, id);
    expect(approved.ok).toBe(true);
    const first = await pushTicketDraft(userA, approved.draft!, creator(calls, "ABC-77"));
    expect(first).toMatchObject({ status: "synced", issueKey: "ABC-77" });

    // A repeat (double click / retry) is a no-op, not a second ticket.
    const again = await pushTicketDraft(userA, (await getUserTicketDraft(userA, id))!, creator(calls));
    expect(again.status).toBe("skipped");
    expect(calls).toHaveLength(1);
    const row = (await getUserTicketDraft(userA, id))!;
    expect(row).toMatchObject({ status: "synced", jiraIssueKey: "ABC-77", syncError: null });
  });

  it("a Jira failure is stored on the row (never thrown) and stays retryable", async (ctx) => {
    if (!ready) return ctx.skip();
    const id = await draftFor(userA);
    const approved = (await approveTicketDraft(userA, id)).draft!;
    const broken: TicketCreator = { createIssue: async () => { throw new Error("project ABC does not exist"); } };
    const out = await pushTicketDraft(userA, approved, broken);
    expect(out).toMatchObject({ status: "failed", message: "project ABC does not exist" });
    const row = (await getUserTicketDraft(userA, id))!;
    expect(row.status).toBe("approved");
    expect(row.syncError).toMatch(/does not exist/);

    // Retry succeeds and clears the error.
    const retry = await pushTicketDraft(userA, row, creator([], "ABC-5"));
    expect(retry.status).toBe("synced");
    expect((await getUserTicketDraft(userA, id))!.syncError).toBeNull();
  });

  it("dismissed drafts never push; approved ones can't be dismissed", async (ctx) => {
    if (!ready) return ctx.skip();
    const calls: unknown[] = [];
    const a = await draftFor(userA);
    expect((await dismissTicketDraft(userA, a)).ok).toBe(true);
    const dismissed = (await getUserTicketDraft(userA, a))!;
    expect((await pushTicketDraft(userA, dismissed, creator(calls))).status).toBe("skipped");
    expect(calls).toHaveLength(0);
    expect((await restoreTicketDraft(userA, a)).ok).toBe(true);

    const b = await draftFor(userA);
    await approveTicketDraft(userA, b);
    expect((await dismissTicketDraft(userA, b)).ok).toBe(false);
    await getDb().delete(ticketDrafts).where(eq(ticketDrafts.userId, userA));
  });
});
