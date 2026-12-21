# Secret and config change requests

Status: design. Nothing here is built yet. The sandbox comes first; live GCP changes need the owner's sign-off.

## Two tiers

| Tier | What | Who changes it | Where |
| --- | --- | --- | --- |
| Secret | Credentials: API secrets, signing keys, passwords, private keys | Trusted people only, directly in Secret Manager | Iris shows holders and rotation dates, never values |
| Config | Values that are not credentials: hosts, ports, flags, public IDs, URLs | Anyone granted edit on that key, through an Iris request | One Secret Manager secret per key, labelled `iris-tier=config` |

The per-key tier list for a deployment is server configuration kept outside this repository (`~/.config/iris-console/secret-tiers.md` on the host), because key names describe production integrations.

Build-time keys (for example `VITE_*`) are compiled into the frontend. Iris marks them build-time; applying one needs a rebuild, not only a new revision.

## Request flow

1. A requester with `config.request` on a key submits **update** (new value) or **add** (new key, tier, value, target services) with a reason.
2. Iris stores the proposed value only in Secret Manager: a new **disabled** version for an update, or a new secret with no accessors and no service bindings for an add. Iris's database keeps the request record, never the value.
3. Iris notifies the approver with a Teams card that links to the request. A pending badge also shows in Iris. (A Cloud Monitoring notification channel is a later option.)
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
| `config.request` | Submit requests for keys granted to you |
| `config.approve` | Approve or deny requests (owner by default) |
| `config.grant` | Grant a person `config.request` on a key |

The live service account gets a custom role limited to secrets labelled `iris-tier=config`: add, enable, disable and destroy versions, create secrets, and update the Cloud Run services that bind them. It never receives `secretmanager.versions.access` on secret-tier keys.

## Build order

1. Sandbox: request, approve and deny on fixture secrets, reusing `SecretEditor.vue`, `ActionReview.vue` and the workspace audit log.
2. Split the production dotenv into per-key config secrets and locked secret-tier secrets, keeping service behavior identical.
3. Live: the scoped service account, Teams notification, then enable for the config tier.
