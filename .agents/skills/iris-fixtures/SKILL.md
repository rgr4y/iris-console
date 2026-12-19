---
name: iris-fixtures
description: Use for Iris Console API, permission matrix, fixture, isolation, and Google IAM test work. Keep infrastructure and login test traffic local.
---

# Test permissions in isolation

Read [the GCP handoff](../../../docs/gcp.md). The disposable test launcher binds 127.0.0.1. Keep it separate from the Google-gated tunnel origin. Use `pnpm build` and the disposable server helper in `tests/helpers/fixture.js`. Never SSH, execute infrastructure scripts, use ambient credentials or contact live services to run tests. Use doubles for OAuth token exchange, identity checks and IAM. Keep the web client JSON outside the checkout.

- Extend `server/fixtures.js` and the provider shapes in `server/google.js` or `server/inventory.js`. Keep the same-origin transport in `server/runtime/api.js`. Normalize the response in `app/utils/consoleApi.ts` and type it in `shared/console.ts`.
- For simulation stories, use the existing `operations/<domain>/` module. Read the [shared state contracts](../../../docs/development.md#shared-state-contracts). Keep the sandbox isolated from the IAM adapter. Update the domain coverage entry alongside tests. Have the ui-standards owner regenerate the guide when needed, then run `pnpm stories:check` and `pnpm stories:exercise`.
- Authorize every read and write on the server. Intersect IAM with the union of sets and grants, then remove explicit denies. A hidden link alone provides no protection. Never fall back to another actor or resource on missing data.
- Preserve the web-only Google preview and isolate it from shared fixture writes. Check denied actors, expired sessions, conflicting versions, unexpected fields, provider failures, and redaction. Keep secret values out of UI JSON and audit messages.
- Run `node --test tests/runtime.test.js tests/iam.test.js tests/login.test.js tests/integration.test.js` after building. Verify tests use temporary state and stop their own processes.
