import test from "node:test";
import assert from "node:assert/strict";
import { buildFeed } from "../server/build-feed.js";

const scope = {
  project: "sample-project",
  projectNumber: "123",
  region: "us-west1",
};
const parent = "projects/sample-project/locations/us-west1";
function build(id, status = "SUCCESS") {
  return {
    id,
    status,
    name: parent + "/builds/" + id,
    projectId: scope.project,
  };
}
test("paginates active builds independently, deduplicates and caps recent history", async () => {
  const calls = [];
  const feed = await buildFeed({
    ...scope,
    request: async (href) => {
      const { pathname, searchParams: q } = new URL(href);
      if (!pathname.endsWith("/builds")) return {};
      calls.push(q);
      if (q.has("filter"))
        return q.has("pageToken")
          ? { builds: [build("old", "PENDING")] }
          : { builds: [build("0", "WORKING")], nextPageToken: "next" };
      return { builds: Array.from({ length: 11 }, (_, i) => build(String(i))) };
    },
  });
  assert.equal(calls.length, 3);
  assert.equal(calls.find((q) => !q.has("filter")).get("pageSize"), "10");
  for (const status of ["WORKING", "PENDING", "QUEUED"])
    assert.ok(calls[0].get("filter").includes(status));
  assert.equal(feed.builds.length, 11);
  assert.deepEqual(
    feed.builds.slice(0, 2).map((x) => x.status),
    ["WORKING", "PENDING"],
  );
});
test("only matches pushed digests, strips secrets and retains partial targets", async () => {
  const hash = "sha256:" + "a".repeat(64);
  const name = "gcr.io/sample-project/web:latest";
  const row = {
    ...build("abc"),
    name: "projects/123/locations/us-west1/builds/abc",
    substitutions: {
      _KEY: "sensitive",
      BRANCH_NAME: "main",
      COMMIT_SHA: "abcdef123",
      REPO_NAME: "web",
    },
    steps: [{ id: "compile", args: ["sensitive"], status: "SUCCESS" }],
    results: { images: [{ name, digest: hash }] },
  };
  const feed = await buildFeed({
    ...scope,
    request: async (url) => {
      if (url.endsWith("/workerPools")) throw Error("sensitive");
      if (url.endsWith("/services"))
        return {
          services: [name, name + "@" + hash].map((image, i) => ({
            name: parent + "/services/web-" + i,
            template: { containers: [{ image }] },
          })),
        };
      return { builds: [row] };
    },
  });
  assert.equal(feed.targetsUnavailable, true);
  assert.deepEqual(feed.builds[0].targets, ["Service web-1"]);
  assert.deepEqual(feed.builds[0].images, [name + "@" + hash]);
  assert.equal(feed.builds[0].branch, "main");
  assert.doesNotMatch(JSON.stringify(feed), /sensitive/);
});
test("rejects foreign builds, contradictory ids and incomplete lists", async () => {
  for (const response of [
    { builds: [{ ...build("a"), projectId: "another" }] },
    { builds: [{ ...build("a"), id: "b" }] },
    {
      builds: [
        {
          ...build("a"),
          name: "projects/123/locations/us-west1/builds/a",
          projectId: undefined,
        },
      ],
    },
    { nextPageToken: "repeat" },
    { executionErrors: [{}] },
  ]) {
    await assert.rejects(
      buildFeed({ ...scope, request: async () => response }),
    );
  }
});
test("global queries Cloud Build only", async () => {
  const calls = [];
  const feed = await buildFeed({
    ...scope,
    region: "global",
    request: async (url) => {
      calls.push(url);
      return {
        builds: [
          {
            ...build("a"),
            name: "projects/sample-project/locations/global/builds/a",
          },
        ],
      };
    },
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((url) => url.includes("/locations/global/builds?")));
  assert.equal(feed.targetsUnavailable, true);
  assert.deepEqual(feed.builds[0].targets, []);
});
