import { NextResponse } from "next/server";
import { and, desc, eq, gte, lt, isNotNull } from "drizzle-orm";
import type { MyTasksResponse, CreateTicketRequest } from "@mnl-dev-telemetry/shared";
import { getDb } from "@/db";
import {
  events,
  ticketDrafts,
  users,
  worklogDrafts,
  type AgentTokenRow,
} from "@/db/schema";
import { authenticateAgentToken } from "@/lib/auth-token";
import { parseBearerToken } from "@/lib/ingest";
import { wallTimeToUtc, zonedParts } from "@/lib/tz";

/**
 * Shared plumbing for the agent-facing endpoints (`/api/agent/*`, spec §4.4).
 * Agent tokens are write-only plus ONE read scope: the token owner's own data
 * for the current local day (spec §2.4, §5). Both properties are enforced by
 * the queries below — every read filters on the token's `user_id` and the
 * current-day window — not by anything the caller sends.
 */

/** Resolve the bearer token on a request, or a ready-made 401 response. */
export async function authenticateAgentRequest(
  req: Request,
): Promise<{ token: AgentTokenRow } | { error: NextResponse }> {
  const raw = parseBearerToken(req.headers.get("authorization"));
  if (!raw) {
    return {
      error: NextResponse.json({ error: "missing bearer token" }, { status: 401 }),
    };
  }
  const token = await authenticateAgentToken(raw);
  if (!token) {
    return {
      error: NextResponse.json(
        { error: "invalid or revoked token" },
        { status: 401 },
      ),
    };
  }
  return { token };
}

/** `[start, end)` UTC bounds of the local calendar day containing `now`. */
export function localDayBounds(
  now: Date,
  tz: string,
): { date: string; start: Date; end: Date } {
  const { year, month, day } = zonedParts(now, tz);
  const start = wallTimeToUtc(year, month, day, 0, 0, tz);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const end = wallTimeToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    tz,
  );
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${year}-${pad(month)}-${pad(day)}`, start, end };
}

/** `get_my_tasks`: own drafts + issue keys, current local day only. */
export async function getMyTasks(
  userId: string,
  now: Date = new Date(),
): Promise<MyTasksResponse> {
  const db = getDb();
  const [user] = await db
    .select({ tz: users.tz })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const { date, start, end } = localDayBounds(now, user?.tz ?? "Asia/Manila");

  const drafts = await db
    .select({
      issue_key: worklogDrafts.issueKey,
      date: worklogDrafts.date,
      seconds: worklogDrafts.seconds,
      status: worklogDrafts.status,
    })
    .from(worklogDrafts)
    .where(and(eq(worklogDrafts.userId, userId), eq(worklogDrafts.date, date)));

  const recent = await db
    .select({ issueKey: events.issueKey, ts: events.ts })
    .from(events)
    .where(
      and(
        eq(events.userId, userId),
        isNotNull(events.issueKey),
        gte(events.ts, start),
        lt(events.ts, end),
      ),
    )
    .orderBy(desc(events.ts))
    .limit(200);

  const seen = new Set<string>();
  for (const r of recent) if (r.issueKey) seen.add(r.issueKey);

  return { date, drafts, recent_issue_keys: [...seen].slice(0, 20) };
}

/** `create_ticket`: idempotent insert of a DRAFT ticket owned by `userId`. */
export async function createTicketDraft(
  userId: string,
  req: Required<Pick<CreateTicketRequest, "request_uuid" | "title" | "project">> & {
    description?: string;
  },
): Promise<{ id: string; duplicate: boolean }> {
  const db = getDb();
  const [inserted] = await db
    .insert(ticketDrafts)
    .values({
      userId,
      requestUuid: req.request_uuid,
      title: req.title,
      description: req.description ?? "",
      project: req.project,
    })
    .onConflictDoNothing({
      target: [ticketDrafts.userId, ticketDrafts.requestUuid],
    })
    .returning({ id: ticketDrafts.id });
  if (inserted) return { id: inserted.id, duplicate: false };

  const [existing] = await db
    .select({ id: ticketDrafts.id })
    .from(ticketDrafts)
    .where(
      and(
        eq(ticketDrafts.userId, userId),
        eq(ticketDrafts.requestUuid, req.request_uuid),
      ),
    )
    .limit(1);
  return { id: existing!.id, duplicate: true };
}
