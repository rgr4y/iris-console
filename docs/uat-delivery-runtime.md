# Iris UAT · Delivery, runtime and database access

Use a fresh Iris sandbox session. Select **Admin → NotaryDash Development** unless the check calls for a different role or environment. The actions below run against fixtures. Use fictional names only.

## Optional browser rechecks

| Check | What to do | Expected |
| --- | --- | --- |
| Saved redeploy targets · IRIS-061 | Open **Settings → Redeploy groups**. Choose `notarydash-web` and `notarydash-www`. Review and save. Reopen the group, then switch to NotaryDash Production. | The two targets stay selected in Development. Production has its own selection. Job definitions and worker pools never appear as service targets. |
| Redeploy after a direct change · BUG-032 | In Development, stage a PHP or build change. From **Redeploy groups**, use **Simulate service configuration change** and set the web timeout to 420 seconds. Review **Redeploy saved group**. Try `unhealthy`, then `healthy`. | Review lists original and proposed revisions, immutable images, per-container impact and traffic before confirmation. The failed health check preserves serving traffic. The verified run shows the new revisions and **Runtime → Web service** shows 420s. The staged change stays pending. |
| Runtime snapshot · BUG-012 | In **Runtime → Web service**, configure PHP 8.3 and queue a deployment in **Delivery → Deployments**. Stage PHP 8.5 before reconciling the queued run. Reconcile successfully, then optionally deploy 8.5 and roll back to the captured 8.3 revision. | The first verified release serves 8.3 while 8.5 stays staged. Rolling back to a captured revision restores its displayed runtime settings. Historical revisions without a captured snapshot show that evidence is unavailable. |
| Secret references · BUG-015 and BUG-016 | In **Access → Shared secrets**, create a fixture reference, link it to Development, and queue a deployment. Rotate before reconciling. Inspect the serving release and the staged review. | The serving revision shows the captured v1 reference and v2 remains pending. An authorized operator can inspect versions. Secret values never appear. Rollback to a revision with unknown references is refused while the environment has an active binding. |
| Database grants · BUG-014 | In **Data → Database users** on `mysql-main`, add `analytics` and create a read-only user scoped to `app`. Test app write and analytics read. Update grants to include analytics. Try the partial outcome first, then the verified one. Revoke access and test again. | Review shows exact before and after grants. The partial result leaves prior grants intact. A verified update changes access, and the revoked user cannot read analytics. |
| Recovery date · BUG-031 | In **Data → Databases**, inspect `reports-pg` and open **Backups & recovery → Restore to time**. Enter `2024-02-30T12:00:00Z` and select Review. | The form rejects the impossible date before confirmation. No recovery instance is created. For a valid-path check, use a UTC timestamp inside the recoverable window shown for the database. |

## Verification evidence

The mobile Chromium run drives the real sandbox controls at 390px. It saves both redeploy targets, queues PHP 8.3 and secret v1, stages PHP 8.5 and v2, reconciles the queue, and checks serving and pending state. It then exercises failed and healthy group redeploys and compares the reviewed timeout with the resulting Runtime view.

A separate 390px Chromium run exercised database grant creation, denial, partial rollback, update, revocation and impossible-date rejection. Fixture tests cover label drift, split traffic, rollback and cross-environment isolation. The live job runner and production rollout are outside this UAT.
