import test from "node:test";
import assert from "node:assert/strict";
import { buildsApi } from "../server/build-api.js";

const email = "alice@example.test";
const scope = "projects/test-project/locations/us-west1";
const serviceAccount =
  "projects/test-project/serviceAccounts/builder@test-project.iam.gserviceaccount.com";
const selection = { region: "us-west1", id: "t1" };
function harness() {
  const signed = { account: { email }, authenticatedAt: Date.now() };
  const env = {
    IRIS_RUN_PROJECT: "test-project",
    IRIS_RUN_PROJECT_NUMBER: "123",
    IRIS_RUN_READER: "reader@test-project.iam.gserviceaccount.com",
    IRIS_RUN_VIEWERS: email,
    IRIS_RUN_REGIONS: "us-west1",
    IRIS_BUILD_OPERATORS: email,
    IRIS_BUILD_TRIGGERS: "us-west1/t1",
  };
  const trigger = {
    id: "t1",
    name: "deploy",
    resourceName: scope + "/triggers/t1",
    serviceAccount,
    github: { owner: "org", name: "app", push: { branch: "^main$" } },
    approvalConfig: { approvalRequired: true },
  };
  const audit = [],
    runs = [],
    permissions = [],
    denied = new Set();
  const state = { current: true, status: 200 };
  const options = {
    env,
    signed,
    current: () => state.current,
    tokenFor: async (reader) => {
      assert.equal(reader, env.IRIS_RUN_READER);
      return "mock";
    },
    reserve: (ticket, actor) => {
      audit.push([
        actor,
        ticket.project,
        ticket.region,
        ticket.id,
        ticket.branch,
      ]);
      return (...args) => audit.push(args);
    },
    send: async (url, init) => {
      assert.equal(init.headers.Authorization, "Bearer mock");
      assert.equal(init.redirect, "error");
      const path = new URL(url).pathname;
      const payload = init.body && JSON.parse(init.body);
      if (path.endsWith(":testIamPermissions")) {
        permissions.push([url, payload.permissions]);
        return Response.json({
          permissions: payload.permissions.filter((p) => !denied.has(p)),
        });
      }
      if (path === "/v1/" + scope + "/triggers")
        return Response.json({ triggers: [trigger] });
      if (path === "/v1/" + scope + "/triggers/t1")
        return Response.json(trigger);
      if (path === "/v1/" + scope + "/triggers/t1:run") {
        runs.push(payload);
        return Response.json(
          { metadata: { build: { id: "b1" } } },
          { status: state.status },
        );
      }
      assert.fail(url);
    },
  };
  const call = (action, body) => buildsApi({ ...options, action, body });
  return {
    env,
    signed,
    trigger,
    audit,
    runs,
    permissions,
    denied,
    state,
    review: (body = selection) => call("review", body),
    execute: (token, confirm = true) => call("execute", { token, confirm }),
  };
}
test("review checks both IAM targets, preserves approval and permits one confirmed submission", async () => {
  const h = harness();
  const { token, approval, missing } = await h.review();
  assert.ok(token);
  assert.equal(approval, true);
  assert.deepEqual(missing, []);
  assert.deepEqual(h.permissions, [
    [
      "https://cloudresourcemanager.googleapis.com/v1/projects/test-project:testIamPermissions",
      ["cloudbuild.builds.create"],
    ],
    [
      "https://iam.googleapis.com/v1/" + serviceAccount + ":testIamPermissions",
      ["iam.serviceAccounts.actAs"],
    ],
  ]);
  assert.deepEqual(h.runs, []);
  await assert.rejects(h.execute(token, false), { code: 409 });
  await assert.rejects(h.execute("wrong"), { code: 409 });
  assert.deepEqual(h.audit, []);
  const results = await Promise.allSettled([
    h.execute(token),
    h.execute(token),
  ]);
  assert.deepEqual(results.find((r) => r.status === "fulfilled")?.value, {
    buildId: "b1",
  });
  assert.equal(results.find((r) => r.status === "rejected")?.reason.code, 409);
  assert.deepEqual(h.runs, [
    {
      projectId: "test-project",
      triggerId: "t1",
      source: { branchName: "main" },
    },
  ]);
  assert.deepEqual(h.audit, [
    [email, "test-project", "us-west1", "t1", "main"],
    ["accepted", "b1"],
  ]);
});
test("a missing permission invalidates the prior review", async () => {
  for (const permission of [
    "cloudbuild.builds.create",
    "iam.serviceAccounts.actAs",
  ]) {
    const h = harness(),
      first = await h.review();
    h.denied.add(permission);
    const rejected = await h.review();
    assert.equal(rejected.token, undefined);
    assert.deepEqual(
      rejected.missing.map((m) => m.split(" ")[0]),
      [permission],
    );
    await assert.rejects(h.execute(first.token), { code: 409 });
    assert.deepEqual(h.audit, []);
  }
});
test("wrong operator, viewer, session, or trigger cannot use a review", async () => {
  const h = harness();
  await assert.rejects(h.review({ ...selection, region: "global" }), {
    code: 403,
  });
  await assert.rejects(h.review({ ...selection, id: "other" }), { code: 403 });
  const { token } = await h.review();
  await assert.rejects(harness().execute(token), { code: 409 });
  for (const key of ["IRIS_BUILD_OPERATORS", "IRIS_RUN_VIEWERS"]) {
    h.env[key] = "other@example.test";
    await assert.rejects(h.execute(token), { code: 403 });
    h.env[key] = email;
  }
  h.state.current = false;
  await assert.rejects(h.execute(token), { code: 401 });
  assert.deepEqual(h.audit, []);
});
test("expired review and stale authentication fail closed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const h = harness(),
    { token } = await h.review();
  t.mock.timers.tick(120001);
  await assert.rejects(h.execute(token), { code: 409 });
  t.mock.timers.tick(780000);
  await assert.rejects(h.review(), { code: 403 });
  assert.deepEqual(h.audit, []);
});
test("changed scope invalidates execution", async () => {
  for (const patch of [
    { IRIS_RUN_REGIONS: "us-east1" },
    { IRIS_RUN_PROJECT: "other-project" },
    { IRIS_BUILD_TRIGGERS: "global/t1" },
  ]) {
    const h = harness(),
      { token } = await h.review();
    Object.assign(h.env, patch);
    await assert.rejects(h.execute(token), { code: 409 });
    assert.deepEqual(h.audit, []);
  }
});
test("audit distinguishes provider denial and ambiguous outcome without replay", async () => {
  for (const [status, outcome, code] of [
    [403, "denied", 409],
    [503, "unknown", 502],
  ]) {
    const h = harness(),
      { token } = await h.review();
    h.state.status = status;
    await assert.rejects(h.execute(token), { code });
    await assert.rejects(h.execute(token), { code: 409 });
    assert.deepEqual(h.audit[1], [outcome]);
    assert.equal(h.runs.length, 1);
  }
});
test("disabled after review is audited without submission", async () => {
  const h = harness(),
    { token } = await h.review();
  h.trigger.disabled = true;
  await assert.rejects(h.execute(token), { code: 409 });
  assert.deepEqual(h.audit[1], ["denied"]);
  assert.deepEqual(h.runs, []);
});
test("another authorized operator cannot inherit an existing review", async () => {
  const h = harness(),
    { token } = await h.review();
  const other = "bob@example.test";
  h.env.IRIS_BUILD_OPERATORS = h.env.IRIS_RUN_VIEWERS = email + "," + other;
  h.signed.account = { email: other };
  await assert.rejects(h.execute(token), { code: 409 });
  assert.deepEqual(h.audit, []);
  assert.deepEqual(h.runs, []);
});
test("a change to the approved service account or approval requirement prevents execution", async () => {
  for (const change of [
    { serviceAccount: serviceAccount.replace("builder@", "other@") },
    { approvalConfig: { approvalRequired: false } },
    { substitutions: { _TARGET: "other" } },
    { filename: "other.yaml" },
    { build: { steps: [{ name: "other-image" }] } },
  ]) {
    const h = harness(),
      { token } = await h.review();
    Object.assign(h.trigger, change);
    await assert.rejects(h.execute(token), { code: 409 });
    assert.deepEqual(h.runs, []);
  }
});
