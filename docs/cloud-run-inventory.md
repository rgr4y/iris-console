# Read Cloud Run from Overview

Sign in with Google and open Overview. The Cloud Run card reads the configured project on page load and when you choose **Refresh services**. QA and sandbox identities cannot use this endpoint.

## Configure the backend

Set these environment variables on the Iris server before starting it. Replace the example reader and viewer. Every listed viewer can read all services in the listed regions, independent of their personal Cloud IAM roles. Use only trusted verified Google accounts. Omit IRIS_RUN_READER to disable access.

```sh
export IRIS_RUN_PROJECT=notarydash
export IRIS_RUN_REGIONS=us-west1
export IRIS_RUN_READER=iris-inventory@notarydash.iam.gserviceaccount.com
export IRIS_RUN_VIEWERS=operator@example.com
pnpm build
pnpm tunnel:origin
```

For Cloud Build, set `IRIS_RUN_PROJECT_NUMBER` to the verified numeric project number for `IRIS_RUN_PROJECT`. Iris checks both identifiers when Google returns numeric resource paths. The reader also needs `cloudbuild.builds.list` for builds and `run.workerpools.list` for worker pools.

Use comma-separated email addresses and up to 12 comma-separated regions. The project and regions are server settings. No project parameters are accepted from browsers.

Give the dedicated reader a project role limited to [run.services.list](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/list) and [monitoring.timeSeries.list](https://docs.cloud.google.com/monitoring/access-control). Enable the Cloud Run and Monitoring APIs. The backend uses the Cloud Platform scope with IAM limiting the reader. Browser sign-in still requests only openid, email and profile.

Attach that account to the runtime or configure Application Default Credentials with permission to impersonate only that reader (iam.serviceAccounts.getAccessToken on the reader, with the IAM Credentials API enabled). Iris uses a short-lived impersonated token when the source differs. It never sends the source token to the inventory APIs in that case. No key upload or CLI is required in Iris.

## Verify

Compare a known service and its latest ready revision with Cloud Run. Refresh after a rollout. Counts combine active and idle instances across revisions using [Cloud Monitoring](https://docs.cloud.google.com/monitoring/api/metrics_gcp_p_z). A timestamp marks the sample interval. A missing sample is unknown. A failed region is distinct from a successful empty list. Configuration values and secrets are excluded from the response.

Verify an unlisted account cannot read inventory. Removing a viewer or changing regions requires restarting the backend. Other inventory and actions retain their existing behavior.
