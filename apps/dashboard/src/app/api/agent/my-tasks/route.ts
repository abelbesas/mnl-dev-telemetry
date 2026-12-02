import { NextResponse } from "next/server";
import { authenticateAgentRequest, getMyTasks } from "@/lib/agent-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/agent/my-tasks — the single read scope an agent token has (spec §5):
 * the token owner's own drafts and issue keys for the current local day.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const auth = await authenticateAgentRequest(req);
  if ("error" in auth) return auth.error;
  return NextResponse.json(await getMyTasks(auth.token.userId));
}
