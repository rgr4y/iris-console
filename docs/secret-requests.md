# Secret and config change requests

Status: the request and approval flow runs in the isolated fixture (QA console and `--ephemeral`) and, when configured, live in signed Google sessions (see **Live mode**). Live approval writes a new Secret Manager version; rolling it out to services is a separate release.

## Two tiers

| Tier | What | Who changes it | Where |
| --- | --- | --- | --- |
| Secret | Credentials: API secrets, signing keys, passwords, private keys | Trusted people only, directly in Secret Manager | Iris shows holders and rotation dates, never values |
| Config | Values that are not credentials: hosts, ports, flags, public IDs, URLs | Anyone granted edit on that key, through an Iris request | One Secret Manager secret per key, labelled `iris-tier=config` |

The per-key tier list for a deployment is server configuration kept outside this repository (a JSON file named by `IRIS_SECRET_TIERS` on the host), because key names describe production integrations.

Build-time keys (for example `VITE_*`) are compiled into the frontend. Iris marks them build-time; applying one needs a rebuild, not only a new revision.

## Request flow

1. A requester with `config.request` on a key submits **update** (new value) or **add** (new key, tier, value, target services) with a reason.
2. Iris stores the proposed value only in Secret Manager: a new **disabled** version for an update, or a new secret with no accessors and no service bindings for an add. Iris's database keeps the request record, never the value.
3. Iris notifies the approver through its notification channels (below). The fixture records who would be notified and never sends.
4. The approver sees the old and new value for config keys, or a fingerprint for secret-tier keys, plus requester, reason and target services.
5. **Approve** enables the version, pins it on the bound services and rolls new revisions through the existing release review. **Deny** destroys the proposed version, or deletes the unbound new secret.
6. A requester cannot approve their own request. Requests expire after 72 hours and expired proposals are destroyed.

## Audit

- GCP Admin Activity and Data Access logs record the Iris service account for every write.
- Iris records requester, approver, reason, key, version and decision in its SQLite audit database, the same pattern as live jobs.
- Version pins make every applied change a revision that can be rolled back.

## Permissions

| Iris permission | Grants |
| --- | --- |
| `secrets.request` | Submit update and add requests |
| `secrets.approve` | Approve or deny other people's requests (owner by default) |

In live mode, `IRIS_SECRET_REQUESTERS` and `IRIS_SECRET_APPROVERS` grant these per account. Per-key grants are not built.

The live service account gets a custom role limited to secrets labelled `iris-tier=config`: add, enable, disable and destroy versions, create secrets, and update the Cloud Run services that bind them. It never receives `secretmanager.versions.access` on secret-tier keys.

## Build order

1. Sandbox: request, approve and deny on fixture secrets, reusing `SecretEditor.vue`, `ActionReview.vue` and the workspace audit log.
2. Split the production dotenv into per-key config secrets and locked secret-tier secrets, keeping service behavior identical.
3. Live: the scoped service account, Teams notification, then enable for the config tier.

## Notification channels

`server/notify.js` exposes one `notify({ title, body, link, type })` and fans out to enabled channels. A failed channel is reported, never thrown, so it cannot block a request or a decision.

| Type | Target stored in Iris | Server configuration |
| --- | --- | --- |
| Telegram | Numeric chat ID or `@channel` | `IRIS_TELEGRAM_BOT_TOKEN` |
| Apprise | Config key on the Apprise API server, optional tag | `IRIS_APPRISE_URL` (reaches Teams, Slack, email and more) |

Manage channels in **Settings → Notifications**: add, send a test, turn off, remove. On the signed-in console this requires a verified email listed in `IRIS_NOTIFY_ADMINS`; channels are saved to `~/.config/iris-console/notifications.json` (mode 0600, override with `IRIS_NOTIFY_FILE`). Endpoints and tokens come only from the server environment, so the browser can never point Iris at a URL. Fixture listeners keep channels in memory and report every send as a dry run.

To get a Telegram chat ID, message the bot, then read `chat.id` from `https://api.telegram.org/bot<token>/getUpdates`.

## Live mode

Signed Google sessions use `server/secret-requests-live.js`; the sandbox and QA console keep the fixture flow.

| Variable | Meaning |
| --- | --- |
| `IRIS_SECRET_WRITER` | Service account Iris impersonates with the host's application default credentials. Unset disables live requests. |
| `IRIS_SECRET_TIERS` | Absolute path to the private tier map: `{ "secrets": { "<name>": { "tier": "config" \| "secret", "services": ["<service>"] } } }` |
| `IRIS_SECRET_REQUESTS_DB` | Absolute path to the request and audit SQLite file (created 0600) |
| `IRIS_SECRET_REQUESTERS` | Comma-separated verified emails who may submit requests |
| `IRIS_SECRET_APPROVERS` | Comma-separated verified emails who may approve or deny other people's requests |
| `IRIS_RUN_PROJECT` | Project for Secret Manager calls (shared with the inventory reader) |

How it differs from the fixture flow:

- **Update** applies to config-tier keys in the tier map. Secret-tier keys are changed directly in Secret Manager.
- **Add** creates `notarydash-prod-cfg-*` (config) or `notarydash-prod-sec-*` (secret) on approval. Approved adds join the list.
- The proposed value waits in the SQLite file until the request is approved, denied, expires or is superseded, and is then cleared. A disabled Secret Manager version would need version-manager rights and would move `latest`.
- Approve re-reads `latest`. If it moved since the request, the request becomes **Superseded** and nothing is written. A failed write returns the request to Pending. A write whose outcome is unknown becomes **Unknown**: check Secret Manager before asking for a new request.
- Approvers see current and proposed values for config keys on review. Secret-tier values never leave the server; responses and notifications carry a fingerprint at most.
- Notifications go to the channels in Settings → Notifications on create and on every decision. They name the key, requester and reason, never a value.

Writer service account access: version add and version metadata read on `notarydash-prod-cfg-*` and `notarydash-prod-sec-*`, value access on `notarydash-prod-cfg-*` only, and secret create for add requests. The host credential needs token creation on the writer.
