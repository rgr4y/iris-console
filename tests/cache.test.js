import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createHash } from "node:crypto";
import { command, snapshots } from "../server/cache.js";
import { runInventory } from "../server/run-inventory.js";
import { buildsApi } from "../server/build-api.js";
import { createLiveJobs } from "../server/jobs-live.js";

// Never touch the host's real Redis from tests.
delete process.env.IRIS_REDIS_SOCKET;
const temp = (t) => {
  // Short path: Unix socket paths are limited to ~104 bytes on macOS.
  const dir = mkdtempSync(join("/tmp", "iris-c-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const fail = async () => {
  throw Error("provider must not be called");
};
function fakeCache(stored) {
  const calls = [];
  return {
    calls,
    async read(endpoint, email) {
      calls.push(["read", endpoint, email]);
      return stored && { ...stored, cached: true };
    },
    save(endpoint, email, value) {
      calls.push(["save", endpoint, email]);
      return value;
    },
  };
}

test("no socket, missing socket and a hung Redis are a quick no-op", async (t) => {
  assert.equal(await snapshots.read("builds", "a@example.test"), null);
  assert.deepEqual(snapshots.save("builds", "a@example.test", { a: 1 }), {
    a: 1,
  });
  const dir = temp(t);
  assert.equal(
    await command(["GET", "k"], { path: join(dir, "none.sock") }),
    null,
  );
  const hung = createServer(() => {}); // accepts, never answers
  const path = join(dir, "hung.sock");
  await new Promise((resolve) => hung.listen(path, resolve));
  t.after(() => hung.close());
  const started = Date.now();
  assert.equal(await command(["GET", "k"], { path, timeout: 100 }), null);
  assert.ok(Date.now() - started < 1000);
});

test("RESP reply split across chunks and multi-byte JSON", async (t) => {
  const path = join(temp(t), "split.sock");
  const value = JSON.stringify({ name: "café ✓" });
  const server = createServer((socket) =>
    socket.once("data", () => {
      const reply = Buffer.from(
        "$" + Buffer.byteLength(value) + "\r\n" + value + "\r\n",
      );
      socket.write(reply.subarray(0, 7));
      setTimeout(() => socket.write(reply.subarray(7)), 20);
    }),
  );
  await new Promise((resolve) => server.listen(path, resolve));
  t.after(() => server.close());
  assert.equal(await command(["GET", "k"], { path }), value);
});

test("a stored snapshot round-trips through a real redis-server", async (t) => {
  const which = spawnSync("redis-server", ["--version"]);
  if (which.error) return t.skip("redis-server not installed");
  const dir = temp(t);
  const path = join(dir, "r.sock");
  const redis = spawn(
    "redis-server",
    [
      "--port",
      "0",
      "--unixsocket",
      path,
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      dir,
    ],
    { stdio: "ignore" },
  );
  t.after(() => redis.kill());
  for (let i = 0; i < 50 && !existsSync(path); i++) await sleep(50);
  process.env.IRIS_REDIS_SOCKET = path;
  t.after(() => delete process.env.IRIS_REDIS_SOCKET);
  const value = { checkedAt: "2026-12-21T00:00:00.000Z", note: "naïve ✓" };
  snapshots.save("builds", "Alice@Example.test", value);
  let read;
  for (let i = 0; i < 20 && !read; i++) {
    await sleep(25);
    read = await snapshots.read("builds", "alice@example.test");
  }
  assert.deepEqual(read, { ...value, cached: true });
  assert.equal(await snapshots.read("builds", "bob@example.test"), null);
  assert.equal(await snapshots.read("cloud-run", "alice@example.test"), null);
  const key =
    "iris:snapshot:v1:builds:" +
    createHash("sha256")
      .update("alice@example.test")
      .digest("hex")
      .slice(0, 32);
  const ttl = Number(await command(["TTL", key], { path }));
  assert.ok(ttl > 6 * 24 * 3600 && ttl <= 7 * 24 * 3600, "TTL " + ttl);
});

test("cached Cloud Run inventory runs the live access checks first", async () => {
  const env = {
    IRIS_RUN_VIEWERS: "viewer@example.test",
    IRIS_RUN_PROJECT: "sample-project",
    IRIS_RUN_REGIONS: "us-west1",
    IRIS_RUN_READER: "viewer@sample-project.iam.gserviceaccount.com",
  };
  const cache = fakeCache({ configured: true, regions: [] });
  await assert.rejects(
    runInventory("other@example.test", env, fail, fail, {
      cached: true,
      cache,
    }),
    { code: 403 },
  );
  await assert.rejects(
    runInventory(
      "viewer@example.test",
      { ...env, IRIS_RUN_READER: "user" },
      fail,
      fail,
      {
        cached: true,
        cache,
      },
    ),
    { code: 503 },
  );
  assert.deepEqual(cache.calls, []);
  assert.deepEqual(
    await runInventory("viewer@example.test", env, fail, fail, {
      cached: true,
      cache,
    }),
    { configured: true, regions: [], cached: true },
  );
  assert.deepEqual(cache.calls, [["read", "cloud-run", "viewer@example.test"]]);
  assert.equal(
    await runInventory("viewer@example.test", env, fail, fail, {
      cached: true,
      cache: fakeCache(null),
    }),
    null,
  );
});

test("cached builds recheck visibility, session, run access and sign-in age", async () => {
  const email = "alice@example.test";
  const env = {
    IRIS_RUN_PROJECT: "test-project",
    IRIS_RUN_READER: "reader@test-project.iam.gserviceaccount.com",
    IRIS_RUN_VIEWERS: email,
    IRIS_RUN_REGIONS: "us-west1",
    IRIS_BUILD_OPERATORS: "",
    IRIS_BUILD_TRIGGERS: "us-west1/t1",
  };
  const stored = {
    project: "test-project",
    fresh: true,
    checkedAt: "2026-12-20T00:00:00.000Z",
    groups: [
      {
        region: "us-west1",
        builds: [],
        triggers: [{ id: "t1", branch: "main", allowed: true }],
      },
    ],
  };
  const cache = fakeCache(stored);
  const call = (signed, current = () => true, e = env) =>
    buildsApi({
      signed,
      current,
      action: "list",
      env: e,
      tokenFor: fail,
      send: fail,
      cached: true,
      cache,
    });
  await assert.rejects(call({ account: { email: "eve@example.test" } }), {
    code: 403,
  });
  assert.deepEqual(cache.calls, []);
  await assert.rejects(
    call({ account: { email } }, () => false),
    { code: 401 },
  );
  const result = await call({ account: { email }, authenticatedAt: 0 });
  assert.equal(result.cached, true);
  assert.equal(result.fresh, false);
  assert.equal(result.groups[0].triggers[0].allowed, false);
  const operator = await call(
    { account: { email }, authenticatedAt: Date.now() },
    () => true,
    { ...env, IRIS_BUILD_OPERATORS: email },
  );
  assert.equal(operator.fresh, true);
  assert.equal(operator.groups[0].triggers[0].allowed, true);
});

test("cached live jobs require the current signed session and live reads are stored", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "iris-job-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = fakeCache({ jobs: [], history: [], checkedAt: 1 });
  const provider = { authorize: async () => true, latest: async () => null };
  const svc = createLiveJobs(join(dir, "audit.db"), provider, cache);
  t.after(() => svc.close());
  let current = true;
  const signed = {
    expires: Date.now() + 60000,
    db: { users: [{ id: "google", email: "ops@example.test" }] },
  };
  const get = (cached, s = signed) =>
    svc.handle({
      path: "/api/live-jobs",
      method: "GET",
      signed: s,
      cached,
      isCurrentSession: () => current,
    });
  await assert.rejects(get(true, { ...signed, expires: Date.now() - 1 }), {
    code: 401,
  });
  current = false;
  await assert.rejects(get(true), { code: 401 });
  assert.deepEqual(cache.calls, []);
  current = true;
  assert.equal((await get(true)).cached, true);
  const live = await get(false);
  assert.equal(live.cached, undefined);
  assert.deepEqual(cache.calls, [
    ["read", "live-jobs", "ops@example.test"],
    ["save", "live-jobs", "ops@example.test"],
  ]);
});
