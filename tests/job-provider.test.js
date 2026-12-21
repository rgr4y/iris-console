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
test("requires a specific local grant and makes no provider call to authorize", async () => {
  const api = createJobProvider(async () => {
    throw Error("authorize must not call Google");
  }, env);
  await assert.rejects(api.authorize(email, "notarydash-artisan-down"), {
    code: 403,
  });
  await assert.rejects(api.authorize("other", job), { code: 403 });
  await assert.rejects(api.authorize(email, "unknown"), { code: 404 });
  assert.equal(await api.authorize(email, job), true);
  await assert.rejects(
    createJobProvider(async () => ({}), { ...env, IRIS_JOB_GRANTS: "{" })
      .authorize(email, job),
    { code: 503 },
  );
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
  // Real Cloud Run v2 shape: latestCreatedExecution.name is the short execution name.
  const short = createJobProvider(
    async () => ({
      name: base + "/jobs/" + job,
      latestCreatedExecution: {
        name: job + "-j62p2",
        createTime: "2026-12-21T08:03:01Z",
        completionTime: "2026-12-21T08:03:26Z",
        completionStatus: "EXECUTION_SUCCEEDED",
      },
    }),
    env,
  );
  assert.deepEqual(await short.latest(job), {
    execution: base + "/jobs/" + job + "/executions/" + job + "-j62p2",
    createdAt: "2026-12-21T08:03:01Z",
    completedAt: "2026-12-21T08:03:26Z",
    state: "succeeded",
  });
  const foreign = createJobProvider(
    async () => ({ name: base + "/jobs/" + job, latestCreatedExecution: { name: "other-job-x1" } }),
    env,
  );
  await assert.rejects(foreign.latest(job), { code: 502 });
  const never = createJobProvider(async () => ({ name: base + "/jobs/" + job }), env);
  assert.equal(await never.latest(job), null);
  const wrong = createJobProvider(
    async () => ({ name: base + "/jobs/notarydash-artisan-up" }),
    env,
  );
  await assert.rejects(wrong.latest(job), { code: 502 });
});
