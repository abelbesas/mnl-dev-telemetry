# Phase 3 — MCP server + Claude Code hooks (notes)

Local Claude Code / Cursor sessions now report to the same ingestion API as the
git hooks. Cloud-only Claude Code sessions are **out of scope** (they run on a
remote VM with none of this installed).

## What shipped

- `packages/mcp-server` (`@mnl-dev-telemetry/mcp`) — stdio MCP server, five tools,
  bundled to one self-contained `dist/mcp.mjs`.
- Claude Code hooks (`SessionStart`, `SessionEnd`, `Stop`) written into
  `~/.claude/settings.json` by the setup CLI; handled by `agent.js cc <Event>`.
- Setup CLI: `install` is now idempotent for the new pieces (existing installs
  upgrade by re-running it — no uninstall), `status` reports them, `uninstall`
  removes only our entries.
- Dashboard: `GET /api/agent/my-tasks`, `POST /api/agent/tickets`, new
  `ticket_drafts` table (migration `0006`).
- Shared: `agent-api.ts` schemas, `IngestClient.getMyTasks/createTicketDraft`,
  `summary` on `tool_call` metadata, `trigger` on session metadata.
- `docs/devpulse-mvp-brief.md` §4.3/§4.4 rewritten (see "Docs that were stale").

## Follow-up pass (pending items from the first cut, now closed)

- **Spool race fixed.** `spool.ts` now has a short `mkdir` lock plus a
  crash-safe claim → send → settle flow (`claimBatch` / `settleBatch`); the git
  hooks, Claude hooks and MCP server all go through `emitEvents`. Also fixed a
  second race (a fixed `.tmp` filename shared by writers). Tested with 25
  concurrent failing sends (nothing lost, no leftovers) and orphan recovery, and
  with 12 simultaneous real hook processes against a downed server.
- **`log_context` now reaches draft descriptions.** The rollup reads `log_context`
  `tool_call` events and appends `Notes: …` (deduped, newest 5, ≤600 chars,
  deterministic order) to the matching ticket + day. Untouched `draft` rows are
  refreshed when new notes arrive; edited/approved/synced rows are left alone, as
  before.
- **Ticket approval screen.** `/drafts` has a "New ticket from your agent" section:
  **Approve & create** creates the ticket in Jira **as the dev** (their own OAuth
  link — `write:jira-work` was already requested; no service account), **Dismiss**,
  **Restore**, **Retry** on failure. Own-data enforced in `lib/tickets.ts`.
  Migration **`0007`** adds `approved_at`, `synced_at`, `jira_issue_key`,
  `sync_error` to `ticket_drafts` (additive, nullable).
- **Extension shows Claude/MCP state** in the tooltip and the status report: hooks
  on/partial/off, MCP installed/registered/unknown, and the last Claude hook.
- **Hook diagnostics.** The Claude hook now writes `~/.devpulse/cc-last-hook.json`
  (stdin byte count and top-level key NAMES only — never values) and `status`
  prints it. This exists because the first live `session_start` had no `trigger`,
  which means the Mac app's hook input may omit `source`; `status` now shows
  exactly which keys arrive.

## Post-merge live check (2026-12-02) — one real bug found and fixed

`status` showed 25 spooled events and a failed send. Replaying the spool returned
`inserted: 0, skipped: 27`: **every event had already been delivered.** Cause:

- The Vercel function ran in **iad1 (Washington)** while Neon is in **Singapore**
  (`x-vercel-id: sin1::iad1`), so each authenticated request took **~2.5–2.75 s**.
- Every client budget I had set was shorter (git hooks 2 s, Claude hooks 1.2 s,
  MCP 2 s), so each send was abandoned client-side while the server still
  finished it. Idempotency made it harmless to data, but the spool never emptied,
  every hook re-sent the whole backlog, and the Claude `SessionStart`/`Stop` hooks
  blocked a turn for ~1.2 s each.

Fix: hooks and MCP tools are now **spool-first**. They write the event locally
(`enqueueEvents`) and start a detached `agent.js flush` (`spawnBackgroundFlush`,
15 s budget) — a hook returns in ~100 ms regardless of server speed (measured
against a 3 s fake server). The git hook agent's budget is also 15 s (it was
already backgrounded by its shell script). MCP tool results now say "syncing in
the background".

**Infra:** the dashboard's functions are now pinned next to the DB with
`"regions": ["sin1"]` in `apps/dashboard/vercel.json`. Expected effect: request
time drops from ~2.7 s to a few hundred ms, and every page that queries Neon
speeds up. **Takes effect on the next deploy; not yet measured.** To confirm after
deploying, `curl -s -D - -o /dev/null -X POST -H "content-type: application/json"
-d '{"events":[]}' https://<your-app>.vercel.app/api/ingest/events | grep -i
x-vercel-id` should show `sin1::sin1` instead of `sin1::iad1`. If the region ever
needs to change, it must move together with the Neon region.

Verified in the same pass, against the real migrated database: `get_my_tasks`
returns only the caller's current-day data (production route answered), all
ticket-draft gate tests, and the `log_context` → draft-description rollup query.

## Why `task_start` wasn't being called (found 2026-12-02) and the fix

A fresh chat on `main` opened with `MNLDT-13 remove the text …`. The database got
hook events only — no `mcp` rows — so everything landed in the no-ticket bucket.

Cause: Claude Code **defers MCP tools** (only names + server instructions load;
Claude must search for a tool before calling it). For a one-line request Claude
never did. Server `instructions` alone are a weak nudge. The hooks can't help
because they only know the branch (and, by design, never read prompts).

Fix (no prompt parsing, no key-format convention):
1. Register with **`alwaysLoad: true`** via `claude mcp add-json` (verified against
   real Claude Code 2.1.334 in a sandbox HOME: entry stored with `alwaysLoad`, status
   ✔ Connected, re-install idempotent, uninstall clean) and flag the three core
   tools with `_meta: {"anthropic/alwaysLoad": true}`.
2. **`SessionStart` injects standing guidance** (`additionalContext`) telling Claude
   to call `task_start` when it identifies a ticket (from what the user says or
   implies, the branch, or `get_my_tasks`), `task_stop` on a switch, and
   `log_context` at milestones — with the branch name included. Re-injected after
   `compact`. Skipped outside git repos / when logged out.

3. **The stitcher now honours the declaration** (`applyDeclaredTasks`). Even when
   Claude does call `task_start`, the hook events that follow (heartbeats,
   `session_end`) only know the branch, so on `main` they carry no key; without this
   step they would have stayed in the no-ticket bucket and the `task_start` would
   have sat alone. Per repo+branch the declared key now applies to following
   events until `task_stop`, another `task_start`, or a gap over 45 min, and beats
   the branch-derived key. 8 unit tests; deterministic on re-stitch.

Honest limit: this makes the calls far more likely, **not guaranteed**. It is still
Claude's judgment. If real usage shows misses, the remaining options are
convention-based (e.g. a hook that reads a key at the start of the prompt), which
was deliberately not built.

Open questions to confirm in the Mac app: that `additionalContext` from a
`SessionStart` hook reaches the model there (docs say hooks fire in the Desktop
app but don't spell out context-injection parity), and that `alwaysLoad` tools
appear without a search step. Test F8 in `docs/testing.md` checks both.

## Decisions worth knowing

| Decision | Why |
|---|---|
| MCP SDK **v2** (`@modelcontextprotocol/server` 2.4.0, `serveStdio`) | Current stable line; v1 is maintenance-only until ~Jan 2027. |
| Tool-argument schemas in `mcp-server` use **zod 4**; `shared` stays on zod 3 | The SDK needs schemas that convert to JSON Schema (zod 4 / Standard Schema). This bends "schemas live only in shared": only the tool-arg surface is local, it imports shared constants (`ISSUE_KEY_REGEX`, length caps), and every outgoing payload is still parsed by the shared schemas inside `IngestClient`. Moving `shared` to zod 4 would clear this; it touches every package. |
| `log_context` = `tool_call` event with `metadata.summary` | No new event type, so no `event_type` enum migration, and the stitcher already treats `source: mcp` as an AI signal. |
| Hooks are `command` hooks calling the existing `agent.js` | `SessionStart` doesn't allow `http` hooks; reuses the spool-first path. |
| `Stop` → throttled heartbeat, **not** a session end | `Stop` fires every turn. The original brief paired it with `SessionEnd` incorrectly. |
| No `PostToolUse` hook | A process spawn per tool call; the per-turn heartbeat is enough to hold the 45-min gap. |
| MCP registered via `claude mcp add-json --scope user` (with `alwaysLoad`), not by editing `~/.claude.json` | The docs say Claude Code owns that file. Fallback: print the command. Cursor's `~/.cursor/mcp.json` is merged directly. |
| One send path (`emit.ts`) for git hooks' siblings, cc hooks and MCP | Spool/timeout/idempotency semantics live in one place. |
| OpenTelemetry export not used | Targets OTLP not our API, carries `user.email` by default, opt-in flags export prompts. Phase 8 candidate behind a filtering collector. |

## Privacy (spec §2) — how it's enforced

- The cc hook reads only `cwd`, `source`, `reason` from stdin; `transcript_path`
  and message fields are never read. Tested.
- `cwd` is reduced to a repo basename; non-git directories emit nothing.
- `log_context` / `create_ticket` text passes a tripwire (rejects code fences and
  file paths). It is a tripwire, not a classifier. The server `instructions` tell
  the agent what a safe summary looks like.
- `get_my_tasks` filters on the token's `user_id` and the user's current local day
  in the query itself.
- `create_ticket` can only insert a `draft`; nothing reaches Jira.

## Verification status — be precise

**Verified**
- `pnpm typecheck` (8 tasks) and `pnpm build` pass.
- Unit/integration: shared 37, setup-cli 52, mcp-server 8, vscode-extension 84, all passing.
- Built `mcp.mjs` over real stdio against a fake API: `tools/list`, `task_start`
  (bearer token + event shape), `get_my_tasks`.
- Sandboxed end to end (throwaway `HOME`): `install` → idempotent re-`install` →
  real `agent.js cc …` hooks → events at a fake server → server-down spool (exit 0) →
  `uninstall` restores the original `settings.json` byte-for-byte. Found and fixed
  a bug there (branch was null in repos with no commits).

**Verified live by you (2026-12-02):** hooks fire from the Claude Mac app
(`session_start` + `heartbeat` with repo/branch/issue key reach Neon) and the MCP
tools register and appear in a session.

**Not verified — do these before relying on it**
1. ~~Migrations 0006/0007~~ — both applied; the DB-backed tests
   (`tickets`, `agent-api`, `rollup-notes-db`, `drafts-db`) now run and pass.
2. **Live Jira ticket creation** — `POST /rest/api/3/issue` with the dev's OAuth
   token has never been exercised (needs a connected Jira). Failures are stored on
   the row and retryable, but the happy path against real Atlassian is unproven.
3. ~~DB runner for `log_context` notes~~ — covered by `rollup-notes-db.test.ts`.
4. **`session_end` on the Mac app** — whether/when it fires for a chat you leave
   open is unobserved. The tracker doesn't depend on it (45-minute gap closes
   sessions; end time = last event).
5. **MCP Inspector** — not run (downloads a package; command in `docs/testing.md`).
6. **Unprompted `task_start`** — whether Claude calls it on its own is the day of
   real usage you're running; see the SQL in `docs/testing.md`.

## Known limitations / follow-ups

- Jira has no idempotency key for create-issue. If Jira accepts a ticket but the
  follow-up DB write fails, a retry would create a duplicate; each ticket carries a
  `mnl-dev-telemetry-draft-<id>` label so it is findable. A JQL probe before create
  would close this.
- `session_end` also fires on `/clear` and `/resume`; the stitcher closes a session
  on any `session_end`. The paired `session_start` reopens it, so reported time is
  unaffected, but session counts inflate slightly.
- Very long single turns (>45 min with no `Stop`) could still split a session; that
  is where a `PostToolUse` hook would earn its keep.
- Ticket drafts are always created as issue type `Task`, and the agent supplies the
  project key; there is no per-user default project or type mapping yet.
- `rollup.ts` used to contain a literal NUL byte (as a map-key separator), which
  made git and grep treat it as binary. It is now the escape `\u0000`.

## Docs that were stale (fixed in `docs/devpulse-mvp-brief.md`)

1. `SessionEnd`/`Stop` pairing — `Stop` is per turn.
2. No mention of the 1.5s SessionEnd budget / non-blocking behaviour.
3. `SessionStart` fires on resume/clear/fork/compact, not just "begin".
4. MCP config location — `~/.claude.json` via the CLI, not hand-edited.
5. MCP SDK is v2 with a package split and zod 4; OTel export now exists as an
   alternative (rejected above).
