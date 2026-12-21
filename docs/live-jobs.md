# Live Cloud Run jobs

On the Jobs page, each job shows its last Cloud Run execution. Press Execute, check the target and impact, and explicitly confirm execution. QA and the operations sandbox use fixtures. The Google login client requests only openid, email and profile.

| Job | Effect |
| --- | --- |
| notarydash-migrate | Runs the configured migration against the application database |
| notarydash-artisan-down | Puts the Laravel application into maintenance mode |
| notarydash-artisan-up | Brings the application out of maintenance mode |

All three target project notarydash in us-west1. Laravel maintenance mode affects application request handling. Workers, other services and infrastructure continue according to their configuration.

## Server configuration

Set these values in the hosted Iris backend’s runtime environment. Iris calls Google as the dedicated runner service account: directly when Application Default Credentials already are that account, otherwise through a short-lived impersonated token (the ADC principal needs iam.serviceAccounts.getAccessToken on the runner, the same path as the Cloud Run inventory reader). The audit database needs a persistent, private directory writable by the Iris process.

    IRIS_LIVE_JOBS=1
    IRIS_JOB_PROJECT_NUMBER=<verified numeric project number>
    IRIS_JOB_RUNNER_EMAIL=iris-job-runner@notarydash.iam.gserviceaccount.com
    IRIS_JOB_AUDIT_DB=/absolute/private/path/iris-job-audit.sqlite
    IRIS_JOB_GRANTS={"operator@example.com":["notarydash-migrate","notarydash-artisan-up","notarydash-artisan-down"]}

Replace the example account and operator with the actual identities. In a shell, quote the entire JSON value. The verified numeric project identifier is required to track operations returned under either project identifier.

Each operator needs an Iris grant for the exact job and an affirmative IAM Policy Troubleshooter decision for run.jobs.run on that job. Enable the Cloud Run and Policy Troubleshooter APIs. Give the backend enough policy visibility for these checks and scope its ability to run jobs to these three resources. The runner needs run.jobs.run on each job (roles/run.invoker on the job resource), plus run.jobs.get for each job's last execution and run.operations.get and run.executions.get for status. The backend sends an empty execution request body and uses the deployed job configuration. [Cloud Run execution API](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) · [IAM check API](https://docs.cloud.google.com/policy-intelligence/docs/reference/policytroubleshooter/rest/v3/iam/troubleshoot)

## Hosted service identity

On Google Cloud, attach the dedicated Iris runner service account to the backend runtime and use Application Default Credentials from the runtime. Configure the runtime without a credentials file. Google supplies and refreshes the access tokens. Enable only `notarydash-migrate` in the initial operator grant. Google sign-in still identifies the operator, and the Compute stop/start group continues to use the simulation.

Before enabling the hosted runner, configure durable audit storage. The current SQLite journal needs a private, persistent writable filesystem and a single Iris instance. A multi-instance deployment needs shared transactional storage for the journal and dispatch coordination.

[Attached service account credentials](https://docs.cloud.google.com/docs/authentication/set-up-adc-attached-service-account) · [Cloud Run container filesystem](https://docs.cloud.google.com/run/docs/container-contract#filesystem)

## Execution history

Iris records dispatch before calling Google. Operators with a job grant share the audit trail, which shows the actor on every run. A confirmation belongs to the signed-in session and expires after two minutes or at session expiry, whichever comes first. A repeated confirmation returns the original receipt. The audit database retains the operator, job, timestamps, observed state transitions and provider reference. On an unknown submission outcome, inspect Cloud Run execution history before reviewing another run. A confirmed successful Cloud Run execution reflects the job exit result. Check application health independently after changing maintenance mode.
