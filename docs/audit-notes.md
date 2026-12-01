# Performance + UI audit notes

## Why pages felt slow

| Cause | Where | Fix |
|---|---|---|
| Full re-stitch on **every** page load: `max(stitch_version)` scan over all `task_sessions`, reload all of the user's events, delete + reinsert every session. Team page did it for **all** users; Drafts also ran a full rollup. | `lib/stitch-run.ts`, timeline / tasks / drafts / team pages | `users.sessions_dirty_at` / `users.stitched_at`. Ingest + working-hours edits mark dirty; pages call `runStitch({ ifStale: true })`, which is a no-op when nothing changed. Rollup only runs if a stitch actually rebuilt. Cron still does a forced full rebuild. |
| No indexes on `task_sessions` | `db/schema.ts` | `(user_id, started_at)` and `(user_id, issue_key)` |
| Blocking Jira HTTP call on every Task page view | `lib/estimates.ts` | 5-minute per-instance throttle per (user, ticket); runs in parallel with the stitch |
| Timeline loaded every session ever, unbounded | `timeline/page.tsx` | Default last 30 days + "All time" toggle; pre-window time is carried in via `getPriorSecondsByIssueKey` so progress bars stay correct |
| Serial awaits, duplicate `getUser` / session lookups | pages, layout | `Promise.all`; `getUser` and `getSessionUser` memoised per request with `React.cache` |
| No loading state: navigation looked frozen | `app/(app)/loading.tsx` | Skeleton streams immediately |

**Deploy order matters:** run `pnpm db:migrate` (adds migration `0005`) *before* deploying this code,
because `users` gained two columns and every query selects them.

Staleness semantics: `stitched_at` is stamped with the instant the stitch *started* reading events, so an
event that lands mid-stitch leaves `sessions_dirty_at > stitched_at` and triggers the next rebuild.

## UI

- Sidebar is `position: sticky; height: 100vh` (it previously stretched with the page and its footer
  scrolled away). Collapses to a top bar under 820px.
- Nav: icons, active state with `aria-current`, secondary links separated; user card with avatar.
- Content centred in the remaining space; tokens softened; focus-visible rings; reduced-motion support;
  skip link; sticky day headers on the timeline; segmented range control; tidier empty states.

## Not verified

DB-backed tests skip without Postgres and the app couldn't be rendered against a database on the audit
machine, so the stitch-skip path and the visual changes were checked by typecheck, unit tests and a
production build only. Run through the checklist in the PR/handoff before merging.
