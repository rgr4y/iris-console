import test from "node:test";
import assert from "node:assert/strict";
import { createJobProvider } from "../server/job-provider.js";

const job = "notarydash-migrate",
  email = "operator@example.invalid",
  base = "projects/123/locations/us-west1";
const operation = base + "/operations/fixture",
  execution = base + "/jobs/" + job + "/executions/fixture";
const env = {
  IRIS_JOB_PROJECT_NUMBER: "123",
  IRIS_JOB_GRANTS: JSON.stringify({ [email]: [job] }),
};
test("requires a specific local grant and positive IAM result", async () => {
  let count = 0;
  const api = createJobProvider(async (url, method, body) => {
    count++;
    assert.equal(
      url,
      "https://policytroubleshooter.googleapis.com/v3/iam:troubleshoot",
    );
    assert.equal(method, "POST");
    assert.equal(body.accessTuple.principal, email);
    assert.equal(body.accessTuple.permission, "run.jobs.run");
    assert.equal(
      body.accessTuple.fullResourceName,
      "//run.googleapis.com/projects/notarydash/locations/us-west1/jobs/" + job,
    );
    return { overallAccessState: count === 1 ? "CAN_ACCESS" : "UNKNOWN_INFO" };
  }, env);
  await assert.rejects(api.authorize(email, "notarydash-artisan-down"), {
    code: 403,
  });
  await assert.rejects(api.authorize("other", job), { code: 403 });
  assert.equal(count, 0);
  assert.equal(await api.authorize(email, job), true);
  await assert.rejects(api.authorize(email, job), { code: 403 });
});
test("submits each allowlisted job with empty body, reads only bound execution", async () => {
  const api = createJobProvider(async (url, method, body) => {
    if (method === "POST") {
      assert.deepEqual(body, {});
      assert.match(
        url,
        /jobs\/notarydash-(migrate|artisan-up|artisan-down):run$/,
      );
      return { name: operation };
    }
    if (url.endsWith(operation))
      return { name: operation, done: true, response: { name: execution } };
    assert.ok(url.endsWith(execution));
    return {
      name: execution,
      conditions: [{ type: "Completed", state: "CONDITION_SUCCEEDED" }],
    };
  }, env);
  for (const j of [job, "notarydash-artisan-up", "notarydash-artisan-down"])
    assert.equal(await api.start(j), operation);
  assert.deepEqual(await api.status(job, operation), {
    state: "succeeded",
    execution,
  });
  await assert.rejects(api.status("notarydash-artisan-up", operation), {
    code: 502,
  });
  await assert.rejects(api.status(job, operation.replace("123", "456")), {
    code: 400,
  });
  await assert.rejects(api.start("other"), { code: 404 });
});
test("retains uncertain and failed outcomes", async () => {
  for (const [fields, state] of [
    [{}, "pending"],
    [{ done: true }, "unknown"],
    [{ done: true, error: { code: 1 } }, "cancelled"],
    [{ done: true, error: { code: 13 } }, "failed"],
  ]) {
    const api = createJobProvider(
      async () => ({ name: operation, ...fields }),
      env,
    );
    assert.deepEqual(await api.status(job, operation), { state });
  }
});
test("reads the last execution of an allowlisted job only", async () => {
  const api = createJobProvider(async (url, method) => {
    assert.equal(method, "GET");
    assert.ok(url.endsWith("/jobs/" + job));
    return {
      name: base + "/jobs/" + job,
      latestCreatedExecution: {
        name: execution,
        createTime: "2026-12-21T10:00:00Z",
        completionTime: "2026-12-21T10:01:00Z",
        completionStatus: "EXECUTION_FAILED",
      },
    };
  }, env);
  assert.deepEqual(await api.latest(job), {
    execution,
    createdAt: "2026-12-21T10:00:00Z",
    completedAt: "2026-12-21T10:01:00Z",
    state: "failed",
  });
  await assert.rejects(api.latest("other"), { code: 404 });
  const never = createJobProvider(async () => ({ name: base + "/jobs/" + job }), env);
  assert.equal(await never.latest(job), null);
  const wrong = createJobProvider(
    async () => ({ name: base + "/jobs/notarydash-artisan-up" }),
    env,
  );
  await assert.rejects(wrong.latest(job), { code: 502 });
});
