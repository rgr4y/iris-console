# Google Cloud handoff

## Boundary
Only project notarydash in us-west1 is modeled. The local config.sh and bin/50-services.sh take precedence over older exported YAML. The queue uses 2 vCPU and 4 GiB. The scheduler and Reverb stay at one. The local cap of ten, four sample identities, release history, log entries and telemetry are simulation choices. The code never runs infrastructure scripts. It holds no secret values.

server/google.js and server/inventory.js implement a subset of Google REST. src/api.js consumes these paths over same-origin HTTP. The host is replaced by loopback. Requests must include X-Iris-Demo-Actor (admin, alex, sam or lee), and JSON writes require Content-Type application/json and If-Match set to the current /api/session version. This is a local concurrency guard. Google resource etags remain in PATCH bodies. /api/session and PATCH /api/access/{developer} belong to Iris. /healthz reports the mode. Example reads:

```sh
curl -H 'X-Iris-Demo-Actor: alex' http://127.0.0.1:4783/v2/projects/notarydash/locations/us-west1/services
curl -H 'X-Iris-Demo-Actor: admin' -H 'Content-Type: application/json' -d '{"resourceNames":["projects/notarydash"],"orderBy":"timestamp desc"}' http://127.0.0.1:4783/v2/entries:list
```

## Contracts and access
- [Cloud Run services](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/patch) and [worker pools](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.workerPools/patch) use /v2/projects/notarydash/locations/us-west1/services and /workerPools. List and get use compute.read. PATCH accepts only template.scaling.minInstanceCount,template.scaling.maxInstanceCount for services or scaling.manualInstanceCount for pools. A web-only traffic mask accepts a known revision at 100%. No image, identity, environment, arbitrary command or secret changes. Poll [operations](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.operations/get). Fixture operations finish immediately.
- [Revision list](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services.revisions/list) and [build list](https://cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.builds/list) support releases.read. [Job execution](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) only accepts an empty body on notarydash-migrate:run. Inspect the immutable migration job definition and require explicit production approval before enabling it.
- [Logging](https://cloud.google.com/logging/docs/reference/v2/rest/v2/entries/list) accepts POST /v2/entries:list for one project. [Monitoring](https://cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list) returns request counts for the web fixture. Latency and error charts use client-side samples. Inventory routes and source references are in server/inventory.js. The inventory returns metadata only. There is no secret access or SQL connection.
- There is no general Google proxy. Collection fixtures are single-page and partial. Filters, real long-running operations, pagination, retries and quotas need provider-specific handling. Use separate allowlisted service hosts in a server-side adapter. Never pass an arbitrary caller URL, request body or token through. Reconstruct permitted fields after authorization. Fetch fresh provider etags. Keep local policy versions separate. Stop on unknown scope or stale data.

## Before connecting
1. Replace the demo actor header, identity chooser and sessionStorage with [IAP signed identity verification](https://cloud.google.com/iap/docs/signed-headers-howto). Verify signature, audience, issuer and expiry, restrict ingress to IAP, and bind immutable subject IDs to developers. Use IAM to control IAP entry and derive an explicit ceiling from approved groups or bindings. Missing identity or grants must deny. The demo testIamPermissions route illustrates shape only. [testIamPermissions](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/testIamPermissions) evaluates the caller. A backend credential would evaluate the backend, not the developer. Avoid granting direct Cloud Run mutation rights to people who must go through Iris.
2. server/policy.js applies the IAM-derived ceiling intersected with the union of permission sets and individual grants, with explicit denies winning. The mock ceiling uses Iris capabilities. No self-editing or delegation of access administration. Permission sets are defined in code. Move assignments and audit events to transactional, durable storage before running more than one process. The demo retains 250 events locally.
3. Split read and mutation identities. Use attached service identities with short-lived credentials. Start with only required get/list permissions on approved resources and log views. Restrict metrics and logging to the named project and redact sensitive payloads. Enable additional inventory readers only as needed. Never grant Owner, Editor, secret version access, service account keys, shell access or broad IAM administration.
4. Check [Cloud Run permissions](https://cloud.google.com/run/docs/reference/iam/roles) for each operation. Isolate run.services.update, run.workerpools.update and run.jobs.run by resource. Verify any required actAs binding against the exact runtime identity. Deny run.jobs.runWithOverrides. Scaling and traffic share a broader Google update permission, so enforce distinct Iris checks and field masks server-side. Verify denial tests against a disposable authorized target before enabling writes.

## Optional live IAM check

The normal server stays entirely simulated. For a separate read-only IAM test, choose an already authenticated gcloud account explicitly. From this project run:

```sh
gcloud auth print-access-token YOUR_ACCOUNT | npm run iam
```

Open http://127.0.0.1:4785/#settings and click **Check Google IAM**. The isolated server accepts one short-lived access token via stdin. It sends it only to the fixed Google Cloud Run v2 notarydash-web:testIamPermissions endpoint, with redirects disabled. No Google request runs at startup. Check that your gcloud configuration has no unintended impersonation. The credential determines the caller regardless of the simulated profile. The result does not alter Iris permissions or authenticate browser users. The test process uses fresh disposable fixture state for all other requests. Stop with Ctrl+C and rerun to refresh credentials or switch accounts. Never expose this local tester to other users.

[Google Cloud Run testIamPermissions](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/testIamPermissions) · [gcloud auth print-access-token](https://docs.cloud.google.com/sdk/gcloud/reference/auth/print-access-token)
