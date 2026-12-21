# Google Cloud handoff

## Boundary
The reference stack models NotaryDash in `us-west1`. The separate training catalog also includes an invented Acme project, a second NotaryDash environment and locally created stages. Acme deliberately reuses a service name to exercise scope isolation. It has no connection to an external project. The local config.sh and bin/50-services.sh take precedence over older exported YAML. The queue uses 2 vCPU and 4 GiB. The scheduler and Reverb stay at one. The local cap of ten, four sample identities, release history, log entries and telemetry are simulation choices. The code never runs infrastructure scripts. The resource inventory contains no secret values.

server/google.js and server/inventory.js implement a subset of Google REST. app/utils/consoleApi.ts consumes these paths over same-origin HTTP. The host is replaced by loopback. On the disposable test listener, requests must include X-Iris-Demo-Actor (admin, alex, sam or lee), and JSON writes require Content-Type application/json and If-Match set to the current /api/session version. This is a local concurrency guard. Google resource etags remain in PATCH bodies. /api/session and PATCH /api/access/{developer} belong to Iris. /healthz reports the mode. Start the ephemeral listener on 4799 as described in the README before these reads.

```sh
curl -H 'X-Iris-Demo-Actor: alex' http://127.0.0.1:4799/v2/projects/notarydash/locations/us-west1/services
curl -H 'X-Iris-Demo-Actor: admin' -H 'Content-Type: application/json' -d '{"resourceNames":["projects/notarydash"],"orderBy":"timestamp desc"}' http://127.0.0.1:4799/v2/entries:list
```

## Local session scope

The Nitro route handler in `server/runtime/api.js` dispatches to `server/workspace.js`. Demo requests use the explicit actor header. The login wall links to the Google OAuth endpoint at the registered localhost or HTTPS origin. The tunnel listener requires a loopback proxy and the HTTPS forwarding header. Its public cookies are Secure, host-only and isolated from the local preview. The root callback checks state, PKCE, nonce and verified email. The API requires an authenticated session outside explicit test modes. Google sign-in requests only `openid` and `email` with incremental authorization disabled. The short-lived HTTP-only session is bound to its origin and Google actor. It grants no Cloud Run capabilities, makes no IAM lookup and stores no access token. The service-specific check requires a scope outside the allowed request. No project-wide check is substituted. Signing out discards session state. The simulated permission editor cannot change actual IAM.

## Signed QA and permission help

**Open QA as Admin** opts into the test workspace. Its advanced access is simulated and triggers no live jobs. The browser sends `X-Iris-Preview: isolated` and an explicit fixture actor. The server requires a valid web session, verifies it again after reading the body, then looks up that session’s own workspace. The preview header cannot be combined with the sandbox, IAM probe or login controls. Changing the identity header alone never opens QA. The signed-in Google identity remains separate.

`GET /api/session` returns `permissionHelp` keyed by the effective permissions of the current actor. Explanations come from `server/policy.js`. The administrative matrix can explain an unavailable permission without conferring it. The signed web identity can inspect its own policy with no access to another user’s grants. The IAM check displays service-specific results separately from the Iris grants.

## Secret versions in fixtures

The editor is available in session-bound QA and on the disposable loopback workspace. The normal Google session and the live IAM adapter cannot access these routes. Use synthetic data throughout. The UI requires reveal and edit access. Every route checks `secrets.list` and enforces the additional operation-specific permission on the server.

| Request | Additional permission | Result |
| --- | --- | --- |
| `GET /api/secrets/{id}` | None | Current version, version numbers, resource bindings and a completeness flag. No payload. |
| `POST /api/secrets/{id}/reveal` | `secrets.reveal` | The exact fixture string for the requested numeric `version`. |
| `POST /api/secrets/{id}/versions` | `secrets.edit` | A new version and refreshed metadata. Send `baseVersion`, `value`, `confirm: true` and the current workspace version in `If-Match`. |

The editor hides the payload at confirmation. Numeric bindings stay unchanged, including older pins. A `latest` reference stays symbolic. A missing binding in an incomplete scan is inconclusive. On conflict, fetch the metadata again before another review. The editor preserves LF, CRLF, lone carriage returns, mixed endings and a leading UTF-8 byte order mark through edits and undo. When deleting text would merge two separate line breaks into a CRLF pair, review stops before a version can be created. Undo that edit or separate the breaks and review again. The local JSON request body must be smaller than 32,768 bytes, including encoding overhead.

The fixture keeps values in memory. Do not include values in screenshots, logs or evidence apart from the built-in synthetic demonstration text. An eventual provider adapter would need separate authorization for [adding a Secret Manager version](https://docs.cloud.google.com/secret-manager/docs/add-secret-version) and [changing Cloud Run secret references](https://docs.cloud.google.com/run/docs/configuring/services/secrets). Neither is connected.

## Sandbox API

A signed-in user chooses **Open sandbox** explicitly. The request carries `X-Iris-Sandbox: isolated` and the current principal identifier. This surface never consults the optional IAM adapter. Each signed-in session owns one in-memory sandbox. Signing out or allowing it to expire ends access to that state.

1. Read `GET /api/lab?role=operator` for allowed environments. Pass a returned environment ID as `scope` to load a filtered catalog. Reject an unavailable role or scope. Do not guess a default.
2. Submit the chosen role, scope, action and named fields to `POST /api/lab/review` with JSON and an `If-Match` version. The server validates visible fields and returns the exact target, proposed changes, warnings and a short-lived draft ID.
3. Submit only role, scope and ID to `POST /api/lab/apply` at the same version. The server repeats authorization and recomputes the summary before execution. A draft expires in five minutes and cannot be replayed. A successful write invalidates outstanding drafts. A read discards its working copy.
4. Reload the selected environment. Show pending, failed and unknown outcomes explicitly. Only independently checked fixture results count as verified in the sandbox. A conflict requires another review.

Neither the training catalog nor its request bodies are a Google proxy. Provider work needs the authentication, IAM, audit, operation polling and per-method validation below. The [acceptance guide](acceptance.md) records follow-up checks by workflow.

## Contracts and access
- [Cloud Run services](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/patch) and [worker pools](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.workerPools/patch) use /v2/projects/notarydash/locations/us-west1/services and /workerPools. List and get use compute.read. PATCH accepts only template.scaling.minInstanceCount,template.scaling.maxInstanceCount for services or scaling.manualInstanceCount for pools. A web-only traffic mask accepts a known revision at 100%. No image, identity, environment, arbitrary command or secret changes. Poll [operations](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.operations/get). Fixture operations finish immediately.
- [Revision list](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services.revisions/list) and [build list](https://cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.builds/list) support releases.read. [Job execution](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) only accepts an empty body on notarydash-migrate:run. Inspect the immutable migration job definition and require explicit production approval before enabling it.
- [Logging](https://cloud.google.com/logging/docs/reference/v2/rest/v2/entries/list) accepts POST /v2/entries:list for one project. [Monitoring](https://cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list) returns request counts for the web fixture. Latency and error charts use client-side samples. Inventory routes and source references are in server/inventory.js. The inventory returns metadata only. Provider secret access and SQL connections are disabled.
- There is no general Google proxy. Collection fixtures are single-page and partial. Filters, real long-running operations, pagination, retries and quotas need provider-specific handling. Use separate allowlisted service hosts in a server-side adapter. Never pass an arbitrary caller URL, request body or token through. Reconstruct permitted fields after authorization. Fetch fresh provider etags. Keep local policy versions separate. Stop on unknown scope or stale data.

## Before connecting
1. Replace the demo actor header, identity chooser and sessionStorage with [IAP signed identity verification](https://cloud.google.com/iap/docs/signed-headers-howto). Verify signature, audience, issuer and expiry, restrict ingress to IAP, and bind immutable subject IDs to developers. Use IAM to control IAP entry and derive an explicit ceiling from approved groups or bindings. Missing identity or grants must deny. The demo testIamPermissions route illustrates shape only. [testIamPermissions](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/testIamPermissions) evaluates the caller. A backend credential would evaluate the backend, not the developer. Avoid granting direct Cloud Run mutation rights to people who must go through Iris.
2. server/policy.js applies the IAM-derived ceiling intersected with the union of permission sets and individual grants, with explicit denies winning. The mock ceiling uses Iris capabilities. No self-editing or delegation of access administration. Permission sets are defined in code. Move assignments and audit events to transactional, durable storage before running more than one process. The demo retains 250 events locally.
3. Split read and mutation identities. Use attached service identities with short-lived credentials. Start with only required get/list permissions on approved resources and log views. Restrict metrics and logging to the named project and redact sensitive payloads. Enable additional inventory readers only as needed. Never grant Owner, Editor, secret version access, service account keys, shell access or broad IAM administration.
4. Check [Cloud Run permissions](https://cloud.google.com/run/docs/reference/iam/roles) for each operation. Isolate run.services.update, run.workerpools.update and run.jobs.run by resource. Verify any required actAs binding against the exact runtime identity. Deny run.jobs.runWithOverrides. Scaling and traffic share a broader Google update permission, so enforce distinct Iris checks and field masks server-side. Verify denial tests against a disposable authorized target before enabling writes.

## Isolated IAM adapter

The optional loopback IAM adapter accepts a separately supplied credential via standard input and tests only the configured service. It is separate from browser authentication and is never attached to the tunnel. The automated suite uses a local fetch double. Do not request a broader scope to exercise it. [Cloud Run service authorization scopes](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/testIamPermissions) and [Google identity scopes](https://developers.google.com/identity/openid-connect/openid-connect) describe the distinction.
