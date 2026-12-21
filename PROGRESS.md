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
