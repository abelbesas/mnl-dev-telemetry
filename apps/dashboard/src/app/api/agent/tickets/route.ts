import { NextResponse } from "next/server";
import {
  createTicketRequestSchema,
  type CreateTicketResponse,
} from "@mnl-dev-telemetry/shared";
import { authenticateAgentRequest, createTicketDraft } from "@/lib/agent-api";
import { RateLimiter } from "@/lib/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tickets are rare; a tight window catches a looping agent.
const limiter = new RateLimiter(30, 60_000);

/**
 * POST /api/agent/tickets — stores a DRAFT ticket (spec §4.4). It never talks to
 * Jira: a dev approves the draft on the dashboard, and only then does the
 * server (which alone holds Jira credentials) push it out.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const auth = await authenticateAgentRequest(req);
  if ("error" in auth) return auth.error;

  const { allowed, retryAfter } = limiter.check(auth.token.id, Date.now());
  if (!allowed) {
    return NextResponse.json(
      { error: "rate limit exceeded" },
      { status: 429, headers: { "retry-after": String(retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  const parsed = createTicketRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "validation failed", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { id, duplicate } = await createTicketDraft(
    auth.token.userId,
    parsed.data,
  );
  const res: CreateTicketResponse = { id, status: "draft", duplicate };
  return NextResponse.json(res, { status: duplicate ? 200 : 201 });
}
