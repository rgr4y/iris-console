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
