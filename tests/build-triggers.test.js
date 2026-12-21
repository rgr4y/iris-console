import test from "node:test";
import assert from "node:assert/strict";
import {
  listTriggers,
  runTrigger,
  validBranch,
} from "../server/build-triggers.js";

const config = {
  project: "test-project",
  projectNumber: "123",
  region: "us-west1",
};
const scope = "projects/123/locations/us-west1";
const url =
  "https://cloudbuild.googleapis.com/v1/projects/test-project/locations/us-west1/triggers";
const trigger = {
  resourceName: scope + "/triggers/id1",
  id: "id1",
  name: "deploy",
  github: { owner: "org", name: "app", push: { branch: "^main$" } },
  approvalConfig: { approvalRequired: true },
  substitutions: { secret: "private" },
};
const operation = scope + "/operations/op1";

test("list follows opaque tokens and returns only trigger metadata", async () => {
  const calls = [];
  const result = await listTriggers({
    ...config,
    request: async (path) => {
      calls.push(path);
      return calls.length === 1
        ? { nextPageToken: "+&" }
        : { triggers: [trigger] };
    },
  });
  assert.deepEqual(calls, [
    url + "?projectId=test-project",
    url + "?projectId=test-project&pageToken=%2B%26",
  ]);
  assert.deepEqual(result, [
    {
      id: "id1",
      name: "deploy",
      repo: "org/app",
      branch: "main",
      approval: true,
      disabled: false,
    },
  ]);
});
test("invalid location, repeated tokens and wrong scope fail closed", async () => {
  for (const options of [
    { region: "../" },
    { project: "x/y" },
    { projectNumber: "bad" },
  ])
    await assert.rejects(
      listTriggers({ ...config, ...options, request: assert.fail }),
      { status: 400 },
    );
  for (const page of [
    { nextPageToken: "x" },
    { triggers: {} },
    {
      triggers: [
        {
          ...trigger,
          resourceName: "projects/124/locations/us-west1/triggers/id1",
        },
      ],
    },
  ])
    await assert.rejects(
      listTriggers({ ...config, request: async () => page }),
      { status: 502 },
    );
});
test("re-read before one regional run, preserving only scoped identifiers", async () => {
  for (const event of [
    { github: trigger.github },
    {
      repositoryEventConfig: {
        repository: "repos/app",
        push: { branch: "^main$" },
      },
    },
    { triggerTemplate: { repoName: "app", branchName: "^main$" } },
  ]) {
    const calls = [];
    const result = await runTrigger(
      {
        ...config,
        request: async (...args) => {
          calls.push(args);
          return calls.length === 1
            ? { triggers: [{ ...trigger, github: undefined, ...event }] }
            : {
                name: operation,
                metadata: {
                  build: { id: "b1", name: scope + "/builds/b1", secret: true },
                },
              };
        },
      },
      "id1",
      "main",
    );
    assert.deepEqual(calls, [
      [url + "?projectId=test-project"],
      [
        url + "/id1:run",
        {
          projectId: "test-project",
          triggerId: "id1",
          source: { branchName: "main" },
        },
      ],
    ]);
    assert.deepEqual(result, { buildId: "b1", operation });
  }
});
test("reject branch overrides, disabled triggers and unsupported patterns before POST", async () => {
  for (const branch of [
    "-x",
    "a/b.lock",
    "a//b",
    "refs/heads/main",
    "a..b",
    "x\n",
    { branchName: "main" },
  ])
    assert.equal(validBranch(branch), false);
  for (const change of [
    { disabled: true },
    { github: { push: { branch: ".*" } } },
    { github: { push: { branch: "^dev$" } } },
    { github: { push: { branch: "^main$", invertRegex: true } } },
  ])
    await assert.rejects(
      runTrigger(
        {
          ...config,
          request: async (path, body) => {
            assert.equal(body, undefined);
            return { triggers: [{ ...trigger, ...change }] };
          },
        },
        "id1",
        "main",
      ),
      { status: 409 },
    );
});
test("never retry after an ambiguous or rejected operation", async () => {
  for (const response of [
    { name: "projects/124/locations/us-west1/operations/x" },
    { error: {} },
    { metadata: { build: { id: "../" } } },
    {},
  ]) {
    let posts = 0;
    await assert.rejects(
      runTrigger(
        {
          ...config,
          request: async (path, body) => {
            if (!body) return { triggers: [trigger] };
            posts++;
            return response;
          },
        },
        "id1",
        "main",
      ),
      { status: 502 },
    );
    assert.equal(posts, 1);
  }
});
test("only expose canonical service accounts in this project", async () => {
  const account =
    "projects/test-project/serviceAccounts/runner@test-project.iam.gserviceaccount.com";
  for (const serviceAccount of [
    account,
    account + "/x",
    account.replace("projects/test-project", "projects/other"),
  ]) {
    const [item] = await listTriggers({
      ...config,
      request: async () => ({ triggers: [{ ...trigger, serviceAccount }] }),
    });
    assert.equal(
      item.serviceAccount,
      serviceAccount === account ? account : undefined,
    );
  }
});

test("legacy operation must encode the returned build in this project", async () => {
  const id = "233d7c42-4e7a-48be-8e21-0ac625b667a4";
  const name = "operations/build/test-project/MjMzZDdjNDItNGU3YS00OGJlLThlMjEtMGFjNjI1YjY2N2E0";
  const submit = (operation, build) =>
    runTrigger({
      ...config,
      request: async (_, body) => body
        ? { name: operation, metadata: { build } }
        : { triggers: [trigger] },
    }, "id1", "main");
  assert.deepEqual(await submit(name, { id }), { buildId: id, operation: name });
  await assert.rejects(submit(name.replace("test-project", "other"), { id }));
  await assert.rejects(submit(name, { id: "different" }));
  await assert.rejects(submit(name, {}));
  await assert.rejects(submit(name, { id, buildTriggerId: "other" }));
});
