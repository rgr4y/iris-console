# Progress

## 2026-12-21 — Settings layout

- Outcome: Settings sections use Nuxt UI `UPageCard` (subtle) with horizontal `UFormField` rows and `USeparator`. Project values sit beside their labels; workload groups is a row with an "Open in sandbox" action; notification form labels align (format note moved to `hint`); motion/sounds are label-left, control-right rows; empty states are single muted lines; rows stack below `sm`.
- Changed: `app/pages/index.vue`, `app/components/{Operations,NotificationChannels,IamCheck}.vue`.
- Verification: `node scripts/ui.mjs check`, `nuxt typecheck`, and `node --test tests/{feedback,lab-browser,iam,accessibility,notify}.test.js` (18/18 pass). Viewed at 1440px and 377px against the ephemeral fixture server (`http://127.0.0.1:<port>` only; `localhost` returns "Local origin required").
- Not run: full `pnpm check`.

## 2026-12-21 — Settings section tints

- Outcome: Settings sections reuse the Overview lane treatment — 7% accent wash and accent-coloured heading with an icon. Sky for cloud/access (Project, IAM check, Effective permissions), fuchsia for Notifications, violet for Interface feedback. Shared `.tint`, `.tint-sky`, `.tint-secondary` classes in `app/theme.css`.
- Changed: `app/theme.css`, `nuxt.config.ts` (allowlisted `adjustments-horizontal`, `shield-check`, `key` — the icon client bundle has `scan: false`), the four Settings components.
- Verification: ui check, typecheck, 18/18 settings browser tests; viewed light and dark at 1440px.
- Follow-up: `StackBoard.vue` still holds its own copy of the sky value; could switch to `.tint-sky`.

## 2026-12-21 — Automatic section tints site-wide

- Outcome: every `UCard`/`UPageCard` gets a `tint` root class from `app.config.ts`. `app/theme.css` gives it the Overview lane wash; sibling sections cycle sky → violet → fuchsia via `:nth-child(3n+k of .tint)` (StackBoard lane order); nested cards render plain (white / `--ui-bg-muted`) and inherit the parent accent; `h2`/card titles take the accent. StackBoard lanes now use the shared class instead of their own copy. Explicit `tint-sky`/`tint-secondary` classes removed.
- Verification: ui check, typecheck, full `node --test` suite 316/317 — the one failure was the fixture server exiting during startup on :4797 under parallel load; `tests/accessibility.test.js` re-run alone passes 5/5. Viewed Overview, Compute, Jobs, Monitoring, Releases, Logs, Access, Requests, Audit, Settings, sandbox and a slideover in light; Overview and Access in dark.
- Not checked: the signed-out login card (also a `UCard`, so it is tinted sky).
- Note: the browser pane kept serving a stale JS chunk after rebuild on the same port; a new port fixed it.

## 2026-12-21 — Monitoring selected metric tile

- Root cause: the selected tile used `UButton color="neutral" variant="solid"`, which Nuxt UI renders as `bg-inverted` — black in light mode, white in dark. Pre-existing since the Nuxt migration.
- Outcome: tiles stay `variant="subtle"`; the selected one switches to `color="primary"` (violet wash, primary text) in both modes. `aria-pressed` unchanged.
- Verification: viewed light and dark; `tests/{accessibility,integration,run-inventory,tunnel}.test.js` 13/13.

## 2026-12-21 — Settings rows in a half-width column

- Outcome: label/control rows in Project settings and Interface feedback sit in a `max-w-2xl` column, so controls stay next to their labels on wide screens. The `USeparator`s between rows blended into the tint and are replaced with `space-y-6`. The Notifications add-channel form stays full width (four dense inputs).
- Verification: viewed light and dark at 1440px and at 375px; ui check, typecheck, settings browser tests 18/18.

## 2026-12-21 — Menu focus ring and section heading accents

- Root cause (clipped ring in the Motion dropdown): the global `:focus-visible` outline in `app/theme.css` was unlayered, so it beat Nuxt UI's layered `outline-none` on listbox/menu options and drew a 2px-offset ring that the menu's rounded corners clipped.
- Outcome: the rule moved into `@layer base`; components with their own focus state (Nuxt's `data-highlighted` background) keep it, plain elements still get the ring. Accent heading rule now covers `h3` (sandbox `SandboxSection` titles) and skips `[data-slot="header"] > [data-slot="title"]`, i.e. `UEmpty` messages, which had turned sky blue.
- Verification: keyboard-highlighted option shows no outline (computed `outline-style: none`); sandbox Network › Registration and Requests empty states viewed; ui check and typecheck pass. Full suite: 303/311 with all 8 failures `Fixture server terminated during startup` / `EADDRINUSE`; serial re-run still collided (another session's suite on the same fixed ports, plus my preview servers on 4800–4804, which tests also use). Re-run clean later: 317/317.
- Follow-up: previews on 127.0.0.1:4899 to stay off test ports. Faint active-option highlight and the Chat ID label wrap (~1200px) are still open.

## 2026-12-21 — Compute drawer polish; account name opens Profile

- Outcome: Compute detail drawer (`CloudRunInventory.vue`) leads with the status badge and "Cloud Run reports …", puts the zero-instances reason in its own warning `UAlert` inside the card, and lists details with small muted labels, highlighted values and hairlines between rows. Revision and image are monospace, secrets are badges, and ISO timestamps (`Updated`, `Created`…) go through `localTime()`. The name/email row in the account menu links to `#settings` (Profile), so Profile leaves the sidebar whenever that menu exists (Google sign-in, QA); in simulation there is no account menu and the sidebar keeps it.
- Changed: `app/components/CloudRunInventory.vue`, `app/composables/useWorkspaceNav.ts`, `app/pages/index.vue`, `tests/login.test.js` (callout title lost its period), `tests/tunnel.test.js` (QA reaches Profile via the account menu).
- Verification: ui check, typecheck, build; full suite 319/319. Drawer, account menu and Profile screenshotted in light and dark with a mocked Google session.

## 2026-12-21 — Floating sandbox, remembered sandbox choices, small fixes

- Outcome:
  - Sandbox is a non-modal `UModal` window over the workspace instead of replacing it. Drag it by its title bar (wide screens; 120px of bar always stays reachable, never under the app header), resize from the corner, close with ✕, Escape or "Leave sandbox". Below 1024px it fills the screen under the header. The page underneath stays the one you came from (`useWorkspaceNav` no longer treats `#sandbox…` as a page).
  - Sandbox remembers role, environment and destination per acting identity in `localStorage` (`iris.sandbox.<actor>`) and restores them on open; a role the server refuses is forgotten. Choosing a new environment still starts at its first destination.
  - Alerts default to `subtle` (`app.config.ts`): neutral solid alerts rendered inverted (white on dark), e.g. Access's "Your own permissions are read-only."
  - Access "Effective" pills use `subtle` like the IAM ceiling pills.
  - Page subtitle no longer repeats the region in simulation; it shows only for Google sessions (session expiry).
- Tests: sandbox tests scoped to the sandbox window (it is itself a dialog, and the page underneath can show the same regions).
- Verification: ui check, typecheck, build; full suite 319/319. Desktop drag, dropdowns above the window, Escape close, reopen restoring Operator / Production checked in the browser pane; mobile at 375px; Access pills and subtitle viewed.

## 2026-12-21 — Requests empty state leads with New request

- Outcome: with no requests, `SecretRequests.vue` hides the header "New request" button and puts it in the `UEmpty` as a solid primary action, with a title and one line on what a request does. Without `secrets.request` the empty state shows only "No requests yet".
- Verification: ui check, typecheck, build; full suite 319/319; empty state and the form it opens viewed in the browser pane.

## 2026-12-21 — Live Jobs page with Execute (iris:jobs)

- Outcome: `LiveJobs.vue` lists notarydash-migrate / artisan-up / artisan-down with purpose, last Cloud Run execution (status + zoned time + console link) and an Execute button; confirm modal names the job and its prod effect; the submitted run is followed live (7s polls, age + freshness badge) through to succeeded/failed/cancelled with a failure message; audit table shows actor and zoned times. Denied jobs show a disabled Execute and the reason.
- Server: `job-provider.js` mints the runner token via `readerToken()` (impersonates `IRIS_JOB_RUNNER_EMAIL` from ADC; previously ADC had to *be* the runner, which fails on the local origin's user ADC) and adds `latest()` (Job.latestCreatedExecution). `jobs-live.js` returns per-job latest for granted jobs, `checkedAt`, and a shared audit trail with actor; `/status` is gated by the job grant instead of the original actor. Gates: IRIS_JOB_GRANTS allowlist (Policy Troubleshooter check removed by coordinator decision; no securityReviewer grant), session binding, confirm token, single dispatch.
- IAM needed (coordinator): roles/run.invoker for iris-job-runner SA on the three job resources; run.jobs.get / executions.get / executions.list / operations.get on the SA. Env: IRIS_LIVE_JOBS=1 plus IRIS_JOB_* (docs/live-jobs.md).
- Verification: unit tests (jobs-live, job-provider) pass; typecheck, ui check, build clean; tests/tunnel.test.js (browser, under shared lock) passes. Not verified: a real execution, the console execution URL shape, the runner's current custom-role permissions.
## 2026-12-21 — Live secret requests (iris:requests)

- Outcome: signed Google sessions route `/api/secret-requests` to `server/secret-requests-live.js`: SQLite requests + audit (0600, secure_delete), allowlists (`IRIS_SECRET_REQUESTERS`/`IRIS_SECRET_APPROVERS`), private tier map (`IRIS_SECRET_TIERS`), real latest versions, approve writes a version via the impersonated `IRIS_SECRET_WRITER`, Superseded/Expired/Unknown handling, notifications without values. `SecretRequests.vue` takes rights and identity from the live listing and fetches values on review. Sandbox flow unchanged.
- Verification: `tests/secret-requests-live.test.js` 11/11 with a fake Secret Manager; sandbox, notify, runtime, ui tests; accessibility browser test 5/5; typecheck; build.
- Not verified: the `api.js` route block (no signed-session harness), the live page in a browser, real Secret Manager/IAM.
- Follow-up: nav gate in `useWorkspaceNav.ts` (shell slice) hides Requests for Google sessions; writer SA IAM per the coordinator note.

## 2026-12-21 — iris:shell: refresh-safe routes, breadcrumbs, Dev menu, live nav

- Root cause (refresh bounced to Overview): the Google actor has no fixture permissions, so `#requests`/`#jobs` never entered the nav allowlist, and `#access`/QA pages depended on in-memory `dev`/`qa` flags; the watch in `useWorkspaceNav` then rewrote the hash to `#overview`.
- Outcome:
  - Hash routes `#page/item…` (no server fallback needed; survives refresh, back/forward). Live Google sessions use an explicit list: Overview, Requests, Jobs, Builds, Admin › Settings (Audit hidden: fixture records only). QA/fixture keep permission-based nav. Unpermitted routes redirect to Overview with `location.replace`.
  - QA survives reload (`sessionStorage.qa`, cleared on exit/expiry/sign-out).
  - `UBreadcrumb` Workspace › Page › Item under the header.
  - Header mode badge removed. Google sessions get a Dev popover (sandbox, QA enter/exit, simulation role); fixture mode keeps its header controls.
  - Jobs route renders `LiveJobs` in live sessions; Overview drops LiveJobs and the Dev card.
  - `useRouteItem()` binds drill-ins to the URL: builds (`#builds/<region>/<id>`), Cloud Run drawer (`#overview/<region>/<kind>/<name>`), request review (`#requests/<id>`).
- Verification: typecheck, build (ui check); `tunnel.test.js` extended (live nav, refresh on every live route + drilled items, back/forward, QA refresh, Dev menu at 1400/390/320) passes; accessibility, build-browser, feedback, login, permission-help, secret-requests, stack-drilldown, integration, secret-versions, time, ui: 53/53. Full suite not run (coordinator).

## 2026-12-21 — iris:sidebar: collapsible workspace sidebar

- Outcome: the wide (lg+) sidebar collapses to a 68px icon rail via Nuxt UI's own `UDashboardSidebar collapsible` + `UDashboardSidebarCollapse` (header button, aria-label "Collapse/Expand sidebar", `aria-expanded`). Rail links get tooltips and an `aria-label` (Nuxt UI drops the visible label, which failed axe `link-name`). Group labels (Nuxt UI hides them itself) and the Google Cloud/Built footer are hidden when collapsed. State persists in localStorage key `dashboard-sidebar-workspace` (group `storage="local"`; width stays fixed at 215 via min=max). Mobile dropdown unchanged.
- Changed: `app/pages/index.vue` (sidebar block), `tests/accessibility.test.js` (new rail test on port 4792: widths 215/68, panel only gains the freed width, tooltip, axe on the rail, reload keeps state both ways).
- Verification: typecheck, build (ui check); accessibility + tunnel + feedback browser tests 12/12 under the shared lock. Full suite not run (coordinator).

## 2026-12-21 — Settings layout, site-wide tints, Compute drawer, floating sandbox (iris:settings-layout)

- Outcome:
  - Settings page: `UPageCard` cards with icon titles, tight label/value column (`max-w-2xl`), horizontal `UFormField` rows that stack at `max-sm`, no divider; Notifications empty state is one line; Chat ID description became a `hint`.
  - Site-wide automatic tint: `.tint` class in `app/theme.css` (nth-child cycle sky → primary → secondary, nested cards plain, section headings take the tint, `UEmpty` messages stay neutral), applied to every `UCard`/`UPageCard` via `app.config.ts`. `StackBoard` lanes reuse it.
  - Monitoring: selected metric tile is `primary`/`subtle` (was `neutral solid`, black in light mode).
  - Focus ring moved into `@layer base` so Nuxt's `outline-none` listbox/menu items are no longer clipped by rounded corners.
  - Compute detail drawer (`CloudRunInventory.vue`): status line, reason as a warning callout inside the card, small grey labels with brighter values, monospace revision/image, secret badges with lock icon, Updated/Created in zoned local time.
  - Profile reached from the name in the account menu and removed from the sidebar. Simulation mode has no account menu, so Profile stays in the sidebar there.
  - Sandbox is a non-modal `UModal` floating window: drag by title bar and resize on wide screens (≥120px of the title bar stays on screen below the header), close with ✕/Escape/"Leave sandbox", full-screen under the header on phones. Role, environment and destination are remembered per identity and restored on reopen. A role the server refuses is forgotten.
  - Alerts default to `subtle` (neutral alerts rendered inverted; this also fixes the white read-only notice on Access and about 20 other alerts). Effective access "Allowed" pills now match "Available". The hard-coded region line under page titles is gone; Google sessions still show session expiry.
  - Requests empty state leads with "New request" as the primary action (header button hidden while empty). This part is already logged above.
- Changed: `app/theme.css`, `app/app.config.ts`, `nuxt.config.ts` (icon allowlist), `app/pages/index.vue`, `app/composables/useWorkspaceNav.ts`, `app/components/{Operations,NotificationChannels,IamCheck,Monitoring,StackBoard,CloudRunInventory,SandboxWorkspace,Access,SecretRequests}.vue`. Tests updated: `login`, `tunnel`, `lab-browser`, `stack-drilldown`, `staged-deployment-browser` (scoped to `[role="dialog"]:not(.sandbox-window)` because the sandbox window now counts as a dialog and the page underneath can show the same sections).
- Commits on `settings-layout`: `cb0d5b2`, `b4b38d8`, `792a72d`, `71743cd`, `f5db328`, `4ff9a56`, `e4a66b0`, `f4fe71b`, `50640e5`, `b451e05`, `1f2ffe0`, `a567c6f`, `302bdca`. All merged by the peer "Iris" session into `secret-requests` and `main`, which were pushed by that session. Nothing was pushed from this session.
- Verification: `ui:check`, typecheck and build clean. Full suite 319/319 before the sprint merge. Sprint-merged `secret-requests` (`f817ed3`) reported 331/331 by the peer and was not re-run here. Browser checks in light and dark at 1440px and 375px: Settings, Overview, Compute, Jobs, Monitoring, Releases, Logs, Access, Requests, Audit, sandbox (drag, dropdown layering, Escape, reopen restoring Operator / Production), Compute drawer, account menu and Profile.
- Not verified: the signed-out login card (now a sky-tinted card). The drawer, menu and Profile checks used a faked Google sign-in, not a real session. Nothing re-checked after fast-forwarding to `f817ed3`.
- Follow-up: the active dropdown option highlight (`data-highlighted`) is faint. The Chat ID label wraps at about 1200px. The account-menu name row has no arrow or other hint that it is clickable. Agreed with the peer: commit only on `settings-layout`, run browser tests under `lockf -k /tmp/iris-browser-tests.lock`, and use preview ports 4890–4899 only.

## 2026-12-21 — Iris sprint merge, live release, Jobs table, Redis snapshot cache

- Outcome:
  - Merged the five sprint slices (overview, jobs, requests, shell, sidebar) into `secret-requests` and `main`, released locally and pushed.
  - Live Jobs now gated only by the `IRIS_JOB_GRANTS` allowlist (Policy Troubleshooter check removed; `securityReviewer` deliberately not granted).
  - Remembered sessions kept when live jobs are on (`d492f28`).
  - Requests: removed the two explanatory paragraphs (`2c97a91`, `4f8dc3e`).
  - Jobs page:
    - Shorter descriptions.
    - The "Last execution: Unavailable" bug is fixed: Cloud Run returns the short execution name (`notarydash-migrate-j62p2`) and the server rejected it (`c768ad3`).
    - A 20px job name wrapped and was reverted (`b600ca4`).
    - Three cards replaced by one table: icon, name and purpose, status icon with execution link and zoned time, age, region, Execute (`92bec42`).
  - Page container widened 1350px → 1690px (`df4fe86`).
  - Collapsible sidebar (`e14f4df`).
  - Redis snapshot cache (`64302ee`):
    - Private socket-only Redis, 32MB cap, launchd job on this Mac and ozzy.
    - `server/cache.js` speaks the protocol directly over `IRIS_REDIS_SOCKET`.
    - `?cached=1` on `/api/live-jobs`, `/api/builds`, `/api/cloud-run`.
    - Cached copy served only after the normal auth checks, keyed per account, 7-day TTL.
    - Overview, Builds and Jobs show the stored snapshot with "Refreshing…", then fade in changes.
  - GCP IAM for Jobs:
    - Added job and execution read permissions to the `irisInventoryReader` custom role.
    - Granted `roles/run.invoker` on `notarydash-migrate`, `notarydash-artisan-up` and `notarydash-artisan-down` to `iris-job-runner`.
    - Verified.
  - `iris-secret-writer` service account exists, with IAM-condition-scoped access to `cfg-*` and `-sec-*` secrets.
  - Live settings in `~/.config/iris-console/sprint.env` (mode 600), loaded by the release script alongside `iris.env`.
  - New tool `~/bin/redact`: masks secrets from stdin or the clipboard, keeping the last 3 characters. Self-test 20/20.
  - Queue tasks for shell, overview, jobs, requests and sidebar approved and marked done. The CLI is at `~/.claude/plugins/marketplaces/notarydash-plugins/notarydash/bundled/iris-queue/scripts/work_queue.py`.
- Dotenv split (branch `cl/dotenv-split-4f8fda` in `notarydash-docker-cr`, 3 commits, not pushed, nothing applied):
  - Reworked onto `origin/main`.
  - The 59 config keys become `APP_SECRETS` entries and reuse the `secretVersionWriter` role.
  - Both VMs (nd-app queue sync, nd-dev64 `nd_scheduler`) fetch the per-key secrets.
  - `GEMINI_API_KEY` is already its own secret, so the locked dotenv keeps 40 keys.
  - The live read-only plan covers dotenv v37 and 7 consumers; rollback target is v37.
  - `SMS_DEV` stays in the dotenv.
- Root cause (merge mishap): my first `PROGRESS.md` conflict resolution used BSD `sed -i ''` on a GNU `sed`, so conflict markers were committed. Fixed by amending the unpushed merge. The cache `snapshot-browser` failure was a stale `.output` build from before the merge, not a code fault.
- Verification:
  - Full suite 331/331 after the sprint merge, 332/332 after the sidebar, 339/339 after the cache (rebuilt).
  - Typecheck, build and `ui:check` pass.
  - Not verified: no real job execution; the new Jobs table, "Last execution" and the cache fade-in were not seen in a signed-in browser; the dotenv-split branch was not run live.
- Follow-up:
  - The dotenv split needs Rob's go. Order: build and deploy the queue-health fix (`5740d44`), `create`, `CFG_LIVE=1` and `CFG_WRITER`, re-run `00-foundation.sh`, sync the VMs, then `consumers`, then `reduce`.
  - Until the split runs, no `cfg-*` secrets exist, so live Requests can only add secrets.
  - Iris on ozzy is still on the old build.
  - No real Execute has run yet. Whether to run an `artisan-down` then `artisan-up` pair is undecided.

## 2026-12-21 — Redis snapshot cache for Jobs, Builds, Cloud Run (iris:cache)

- Outcome: Overview, Builds and Jobs show the last stored live read at once (checked time, age, "Refreshing…"), then live data replaces it and only new or changed rows/cards fade in.
  - Server: `server/cache.js` speaks the Redis protocol directly over `IRIS_REDIS_SOCKET` (no `redis` package; one short connection per command, 250 ms limit). Unset, missing or hung socket skips the cache and logs once. Entries are stored per endpoint and per account (hashed email), 7-day TTL.
  - `?cached=1` on `/api/live-jobs`, `/api/builds`, `/api/cloud-run` returns the stored copy (204 if none) only after that endpoint's own auth and permission gates, before any GCP call. Other query strings and POST are still refused.
  - Builds: recent-sign-in and trigger permissions are recomputed per request, not read from the snapshot; "Stale" badge is held back until live data arrives.
  - Jobs: per-job run rights come from the last live load. Execute stays disabled and no status polling starts until live data arrives.
  - Client: `.iris-fresh` marks changed or new rows only (reuses the `iris-view` animation, off under reduced motion).
- Changed: `server/cache.js` (new), `server/build-api.js`, `server/jobs-live.js`, `server/run-inventory.js`, `server/runtime/api.js`, `app/composables/useSnapshot.ts` (new), `app/components/{LiveJobs,BuildPipeline,CloudRunInventory}.vue`, `app/theme.css` (4 lines), `tests/cache.test.js`, `tests/snapshot-browser.test.js`, `tests/login.test.js`.
  - Commits: `7c067c4` (server), `be17799` (client), `64302ee` (merge of `secret-requests` at `e14f4df`, no conflicts).
  - `login.test.js`: an existing browser test's `**/api/cloud-run` mock didn't match `?cached=1`, so the request hit the fixture server (403). It now answers 204; `?cached=1` cases added to the server access test.
- Root cause (coordinator's `snapshot-browser` failure at line 127, "api" never showing Ready): the main checkout's `.output` was built at 09:39, before the cache merge, so it has neither `cached=1` nor `iris-fresh`. Inferred from timestamps and a grep of `.output/public/_nuxt`. The main checkout was back at `e14f4df`, so it could not be run there.
- Verification: typecheck and build (includes `ui:check`) clean on the merged tree. Unit tests 22/22 (cache, build-api, run-inventory, jobs-live), including a throwaway `redis-server` for store/read/expiry. Browser tests under the lock 13/13 (snapshot-browser, build-browser, login, tunnel); `snapshot-browser` also passes with Brave via `CHROMIUM`. A mutation that marked every row fresh made `snapshot-browser` fail.
- Not verified: a real signed-in session against live Redis and GCP; the stale-`.output` fix in the main checkout (needs fast-forward to `64302ee`, `pnpm build`, then `lockf -k /tmp/iris-browser-tests.lock node --test tests/snapshot-browser.test.js`); `tests/runtime.test.js` was run once outside the lock (passed).
- Follow-up: coordinator to rebuild `.output` in the main checkout after merging.
