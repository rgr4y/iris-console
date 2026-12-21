import test from "node:test";
import assert from "node:assert/strict";
import { runInventory } from "../server/run-inventory.js";
const email = "reader@example.invalid";
const env = {
  IRIS_RUN_VIEWERS: email,
  IRIS_RUN_PROJECT: "sample-project",
  IRIS_RUN_REGIONS: "us-west1",
  IRIS_RUN_READER: "viewer@sample-project.iam.gserviceaccount.com",
};
const token = async () => "test";
const service = (name) => ({
  name: "projects/sample-project/locations/us-west1/services/" + name,
  terminalCondition: { state: "CONDITION_SUCCEEDED" },
  template: { containers: [{ env: [{ value: "private-config" }] }] },
});
test("unconfigured, wrong reader and unauthorised viewer never call Google", async () => {
  const fail = async () => {
    throw Error("no provider");
  };
  assert.deepEqual(await runInventory(email, {}, fail, fail), {
    configured: false,
  });
  await assert.rejects(runInventory("other@example.invalid", env, fail, fail), {
    code: 403,
  });
  await assert.rejects(
    runInventory(email, { ...env, IRIS_RUN_READER: "user" }, fail, fail),
    { code: 503 },
  );
  await assert.rejects(runInventory(email, env, fail, fail), { code: 503 });
});
test("service and metric pagination, regional isolation, observed zero and unknown", async () => {
  const calls = [];
  const result = await runInventory(
    email,
    { ...env, IRIS_RUN_REGIONS: "us-west1,us-east1" },
    token,
    async (href, options) => {
      const url = new URL(href);
      calls.push(url);
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer test");
      const next = url.searchParams.has("pageToken");
      if (url.pathname.includes("us-east1"))
        return new Response("", { status: 403 });
      if (/workerPools|builds/.test(url.pathname)) return Response.json({});
      if (url.hostname === "run.googleapis.com")
        return Response.json(
          next
            ? { services: [service("api"), service("other")] }
            : { services: [service("new-web")], nextPageToken: "p2" },
        );
      assert.equal(url.hostname, "monitoring.googleapis.com");
      assert.match(url.searchParams.get("filter"), /us-west1/);
      return Response.json({
        timeSeries: [
          {
            resource: { labels: { service_name: next ? "api" : "new-web" } },
            points: [
              {
                value: { int64Value: next ? "0" : "5" },
                interval: { endTime: new Date().toISOString() },
              },
            ],
          },
        ],
        nextPageToken: next ? undefined : "p2",
      });
    },
  );
  assert.equal(calls.length, 9);
  assert.deepEqual(
    result.regions[0].services.map((s) => [s.name, s.instances]),
    [
      ["new-web", 5],
      ["api", 0],
      ["other", null],
    ],
  );
  assert.match(result.regions[1].error, /denied/);
  assert.doesNotMatch(JSON.stringify(result), /private-config/);
});
test("partial provider failures never return invented counts or empty service results", async () => {
  for (const bad of [false, true]) {
    const result = await runInventory(email, env, token, async (href) =>
      href.includes("monitoring.")
        ? new Response("", { status: 403 })
        : Response.json(
            bad
              ? {
                  services: [
                    { name: "projects/other/locations/us-west1/services/api" },
                  ],
                }
              : { services: [service("api")] },
          ),
    );
    const group = result.regions[0];
    if (bad) assert.ok(group.error);
    else {
      assert.equal(group.services[0].instances, null);
      assert.equal(group.metricsUnavailable, true);
    }
  }
});
const parent = "projects/sample-project/locations/us-west1";
test("regional builds stop at ten and worker details omit private values", async () => {
  const calls = [];
  const result = await runInventory(email, env, token, async (href) => {
    const url = new URL(href);
    if (url.pathname.endsWith("/builds")) {
      calls.push(url);
      const offset = url.searchParams.has("pageToken") ? 6 : 0;
      return Response.json({
        builds: Array.from({ length: 6 }, (_, i) => ({
          name: parent + "/builds/b" + (offset + i),
          status: "SUCCESS",
          steps: [{ args: ["private"] }],
          substitutions: { key: "private" },
        })),
        nextPageToken: "more",
      });
    }
    if (url.pathname.endsWith("/workerPools"))
      return Response.json({
        workerPools: [
          {
            name: parent + "/workerPools/jobs",
            scaling: { manualInstanceCount: 0 },
            template: {
              containers: [
                {
                  image: "repo/image",
                  resources: { limits: { cpu: "2", memory: "2Gi" } },
                  env: [
                    { value: "private" },
                    {
                      valueSource: {
                        secretKeyRef: { secret: "db", version: "private" },
                      },
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
    return Response.json({});
  });
  const group = result.regions[0];
  assert.equal(calls.length, 2);
  assert.equal(calls[0].hostname, "cloudbuild.googleapis.com");
  assert.equal(calls[0].searchParams.get("projectId"), "sample-project");
  assert.equal(calls[0].searchParams.get("pageSize"), "10");
  assert.equal(group.builds.length, 10);
  assert.equal(group.builds[9].name, "b9");
  assert.equal(group.workers[0].instances, undefined);
  assert.deepEqual(group.workers[0].details, {
    "Configured instances": 0,
    CPU: "2",
    Memory: "2Gi",
    Image: "repo/image",
    Secrets: "db",
  });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
test("worker and build failures stay independent from services", async () => {
  for (const denied of [true, false]) {
    const result = await runInventory(email, env, token, async (href) => {
      if (href.endsWith("/services")) return Response.json({});
      if (denied) return new Response("", { status: 403 });
      return Response.json({
        workerPools: [
          { name: parent.replace("west", "east") + "/workerPools/jobs" },
        ],
        builds: [
          { name: parent + "/builds/b", projectId: "other", status: "SUCCESS" },
        ],
      });
    });
    const group = result.regions[0];
    assert.deepEqual(group.services, []);
    for (const error of [group.workerError, group.buildError])
      assert.match(error, denied ? /denied/ : /unavailable/);
  }
});

test("Cloud Build accepts only the configured numeric project alias and matching build identity", async () => {
  const row = {
    name: "projects/123456789/locations/us-west1/builds/b-1",
    projectId: "sample-project",
    id: "b-1",
    status: "SUCCESS",
  };
  const read = async (build, number = "123456789") =>
    (
      await runInventory(
        email,
        { ...env, IRIS_RUN_PROJECT_NUMBER: number },
        token,
        async (href) =>
          Response.json(
            href.includes("cloudbuild.") ? { builds: [build] } : {},
          ),
      )
    ).regions[0];
  const group = await read(row);
  assert.equal(group.builds?.[0]?.name, "b-1");
  assert.equal(group.builds[0].json.name, row.name);
  for (const changed of [
    { projectId: "other" },
    { projectId: undefined },
    { id: "b-2" },
    { name: row.name.replace("west", "east") },
    { name: row.name.replace("123456789", "987654321") },
  ]) {
    assert.ok((await read({ ...row, ...changed })).buildError);
  }
  assert.ok((await read(row, "")).buildError);
});
