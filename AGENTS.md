# AGENTS.md

## Times and freshness

- Show a datetime anywhere it can be relevant: status, checks, builds, requests,
  logs, audit entries, detail drawers. A status with no "as of" time is incomplete.
- Every displayed time carries its zone. Use `app/utils/time.mjs`:
  - `utcTime()` for UTC, which ends in ` UTC`;
  - `localTime()` for the viewer's zone, which ends in the short zone name (PST, CET…).
  Never call `toLocaleString`/`toLocaleTimeString` directly for display.
- Data that is expected to refresh within a window (polling, TTLs) shows its age
  and goes to a warning state past 2 missed windows and an error state past 5
  (`freshness()` in the same file). Don't call manual-refresh data stale; show
  its age instead.
