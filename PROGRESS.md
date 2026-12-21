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
