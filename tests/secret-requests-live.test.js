import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createLiveRequests,
  googleProvider,
  readTiers,
} from "../server/secret-requests-live.js";

// Synthetic names and values only: this repository is public.
const cfg = "notarydash-prod-cfg-example-flag";
const locked = "notarydash-prod-sec-example-key";
const secretValue = "synthetic-credential-do-not-leak";

function fakeSecretManager() {
  const store = new Map([
    [cfg, new Map([[3, "false\n"]])],
    [locked, new Map([[1, "old-credential\n"]])],
  ]);
  const calls = [];
  const sm = {
    store,
    calls,
    fail: null,
    hold: null,
    async latest(secret) {
      calls.push(["latest", secret]);
      const versions = store.get(secret);
      return versions && versions.size ? Math.max(...versions.keys()) : null;
    },
    async access(secret, version) {
      calls.push(["access", secret, version]);
      assert.notEqual(secret, locked, "secret-tier values are never read");
      return store.get(secret).get(version);
    },
    async create(secret) {
      calls.push(["create", secret]);
      if (!store.has(secret)) store.set(secret, new Map());
    },
    async add(secret, value) {
      calls.push(["add", secret]);
      if (sm.hold) await sm.hold;
      if (sm.fail) throw sm.fail();
      const versions = store.get(secret);
      const next = (versions.size ? Math.max(...versions.keys()) : 0) + 1;
      versions.set(next, value);
      return next;
    },
  };
  return sm;
}

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), "iris-requests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse("2026-12-21T12:00:00Z");
  let current = true;
  const sm = fakeSecretManager();
  const sent = [];
  const filename = join(dir, "requests.sqlite");
  const svc = createLiveRequests({
    filename,
    provider: sm,
    tiers: () =>
      new Map([
        [cfg, { tier: "config", services: ["example-web", "example-queue"] }],
        [locked, { tier: "secret", services: ["example-web"] }],
      ]),
    requesters: "asker@example.invalid, both@example.invalid",
    approvers: "boss@example.invalid,both@example.invalid",
    notify: async (message) => {
      sent.push(message);
      return [{ label: "Telegram", status: "sent" }];
    },
    now: () => clock,
  });
  t.after(() => svc.close());
  const call = (email, method, path, body) =>
    svc.handle({
      path: "/api/secret-requests" + path,
      method,
      body,
      email,
      current: () => current,
    });
  return {
    sm,
    sent,
    svc,
    filename,
    call,
    list: (email = "boss@example.invalid") => call(email, "GET", ""),
    request: (email, body) => call(email, "POST", "", body),
    decide: (email, id, decision, body = { confirm: true }) =>
      call(email, "POST", "/" + id + "/" + decision, body),
    advance: (ms) => (clock += ms),
    end: () => (current = false),
  };
}

const update = (value = "true\n") => ({
  kind: "update",
  secret: cfg,
  baseVersion: 3,
  value,
  reason: "Turn the example flag on",
});
const addSecret = {
  kind: "add",
  secret: "notarydash-prod-sec-new-token",
  tier: "secret",
  value: secretValue,
  services: ["example-web"],
  reason: "New integration token",
};

test("create, list, approve writes a version, audits and notifies", async (t) => {
  const h = harness(t);
  const listing = await h.list("asker@example.invalid");
  assert.equal(listing.requester, true);
  assert.equal(listing.approver, false);
  assert.deepEqual(
    listing.secrets.map((s) => [s.id, s.tier, s.version]),
    [
      [cfg, "config", 3],
      [locked, "secret", 1],
    ],
  );
  assert.deepEqual(listing.targets, ["example-queue", "example-web"]);
  assert.match(listing.checkedAt, /Z$/);

  const item = await h.request("asker@example.invalid", update());
  assert.equal(item.status, "Pending");
  assert.equal(item.notified, "Telegram: sent");
  assert.equal(item.values, undefined);
  assert.match(h.sent[0].title, /change request/);
  assert.doesNotMatch(JSON.stringify(h.sent), /true\\n/);

  // Approvers see config values on review; requesters see only their own, without values.
  const review = await h.call("boss@example.invalid", "GET", "/" + item.id);
  assert.deepEqual(review.values, { current: "false\n", proposed: "true\n" });
  const own = await h.call("asker@example.invalid", "GET", "/" + item.id);
  assert.equal(own.values, undefined);
  assert.equal((await h.list("asker@example.invalid")).requests.length, 1);

  const done = await h.decide("boss@example.invalid", item.id, "approve", {
    confirm: true,
    note: "ok",
  });
  assert.equal(done.status, "Approved");
  assert.equal(done.appliedVersion, 4);
  assert.equal(done.decidedBy, "boss@example.invalid");
  assert.equal(h.sm.store.get(cfg).get(4), "true\n");
  assert.match(h.sent.at(-1).title, /approved.*v4/);
  assert.deepEqual(
    h.svc.audit().map((row) => row.action).reverse(),
    ["Requested", "Applying", "Approved"],
  );
  // The proposed value is cleared once decided.
  const after = await h.call("boss@example.invalid", "GET", "/" + item.id);
  assert.equal(after.values, undefined);
  assert.equal((statSync(h.filename).mode & 0o777).toString(8), "600");
});

test("deny clears the value, notifies, and writes nothing", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  const denied = await h.decide("boss@example.invalid", item.id, "deny", { note: "not now" });
  assert.equal(denied.status, "Denied");
  assert.equal(h.sm.store.get(cfg).size, 1);
  assert.match(h.sent.at(-1).title, /denied/);
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), { code: 409 });
});

test("superseded when the latest version moved after the request", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  h.sm.store.get(cfg).set(4, "changed elsewhere\n");
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), {
    code: 409,
    message: /changed since the request/,
  });
  assert.equal((await h.list()).requests[0].status, "Superseded");
  assert.equal(h.sm.store.get(cfg).size, 2);
  // A stale base version is refused at create time too.
  await assert.rejects(h.request("asker@example.invalid", update()), { code: 409 });
});

test("requests expire after 72 hours and cannot be approved", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  h.advance(72 * 3600 * 1000);
  assert.equal((await h.list()).requests[0].status, "Expired");
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), {
    code: 409,
    message: /expired/,
  });
  assert.equal(h.sm.store.get(cfg).size, 1);
});

test("permission checks: allowlists, own request, confirm, tier and session", async (t) => {
  const h = harness(t);
  await assert.rejects(h.list("stranger@example.invalid"), { code: 403 });
  await assert.rejects(h.request("boss@example.invalid", update()), { code: 403 });
  await assert.rejects(
    h.request("asker@example.invalid", { ...update(), secret: locked, baseVersion: 1 }),
    { code: 403, message: /directly in Secret Manager/ },
  );
  await assert.rejects(
    h.request("asker@example.invalid", { ...addSecret, secret: "notarydash-prod-dotenv" }),
    { code: 400 },
  );
  const item = await h.request("both@example.invalid", update());
  await assert.rejects(h.request("asker@example.invalid", update()), {
    code: 409,
    message: /already pending/,
  });
  await assert.rejects(h.decide("asker@example.invalid", item.id, "approve"), { code: 403 });
  await assert.rejects(h.decide("both@example.invalid", item.id, "approve"), {
    code: 403,
    message: /own request/,
  });
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve", {}), { code: 400 });
  h.end();
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), { code: 401 });
  assert.equal(h.sm.store.get(cfg).size, 1);
});

test("secret-tier add: value never leaves the server, approve creates the secret", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", addSecret);
  assert.match(item.proposed, /^sha256:[0-9a-f]{12}$/);
  const seen = [
    item,
    await h.list(),
    await h.list("asker@example.invalid"),
    await h.call("boss@example.invalid", "GET", "/" + item.id),
  ];
  const done = await h.decide("boss@example.invalid", item.id, "approve");
  seen.push(done, await h.list());
  assert.equal(done.appliedVersion, 1);
  assert.equal(h.sm.store.get(addSecret.secret).get(1), secretValue);
  assert.ok(h.sm.calls.some(([name, secret]) => name === "create" && secret === addSecret.secret));
  for (const response of [...seen, h.sent, h.svc.audit()])
    assert.doesNotMatch(JSON.stringify(response), new RegExp(secretValue));
  // Approved adds join the secret list.
  assert.ok((await h.list()).secrets.some((s) => s.id === addSecret.secret && s.version === 1));
});

test("concurrent approvals write once", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  let release;
  h.sm.hold = new Promise((resolve) => (release = resolve));
  const first = h.decide("boss@example.invalid", item.id, "approve");
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(h.decide("both@example.invalid", item.id, "approve"), { code: 409 });
  release();
  assert.equal((await first).status, "Approved");
  assert.equal(h.sm.calls.filter(([name]) => name === "add").length, 1);
});

test("a failed write returns the request to pending; an ambiguous one is marked unknown", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  h.sm.fail = () => Object.assign(Error("boom"), { status: 500 });
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), {
    code: 502,
    message: /Nothing was written/,
  });
  assert.equal((await h.list()).requests[0].status, "Pending");
  // The write landed but the response was lost.
  h.sm.fail = null;
  const add = h.sm.add;
  h.sm.add = async (...args) => {
    await add(...args);
    throw Error("timeout");
  };
  await assert.rejects(h.decide("boss@example.invalid", item.id, "approve"), {
    code: 502,
    message: /outcome unknown/,
  });
  assert.equal((await h.list()).requests[0].status, "Unknown");
});

test("tier map file and Google provider", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "iris-tiers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "tiers.json");
  writeFileSync(file, JSON.stringify({ secrets: { [cfg]: { tier: "config", services: ["a"] } } }));
  assert.deepEqual([...readTiers(file)], [[cfg, { tier: "config", services: ["a"] }]]);
  writeFileSync(file, JSON.stringify({ secrets: { [cfg]: { tier: "public" } } }));
  assert.throws(() => readTiers(file), { code: 503 });
  assert.throws(() => readTiers("relative.json"), { code: 503 });

  const requests = [];
  const respond = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const provider = googleProvider({
    project: "example-project",
    writer: "writer@example-project.iam.gserviceaccount.com",
    tokenFor: async () => "token",
    send: async (url, init) => {
      requests.push([url, init.method || "GET", init.body]);
      if (url.endsWith("/missing/versions/latest")) return respond(404, {});
      if (url.endsWith("/denied/versions/latest")) return respond(403, {});
      if (url.endsWith(":access"))
        return respond(200, { payload: { data: Buffer.from("v").toString("base64") } });
      if (url.endsWith(":addVersion"))
        return respond(200, { name: "projects/1/secrets/" + cfg + "/versions/8" });
      if (url.includes("?secretId=")) return respond(409, {});
      return respond(200, { name: "projects/1/secrets/" + cfg + "/versions/7" });
    },
  });
  assert.equal(await provider.latest(cfg), 7);
  assert.equal(await provider.latest("missing"), null);
  await assert.rejects(provider.latest("denied"), { code: 502, message: /IAM/ });
  assert.equal(await provider.access(cfg, 7), "v");
  await provider.create(cfg, "config");
  assert.equal(await provider.add(cfg, "new"), 8);
  assert.ok(requests.every(([url]) => url.startsWith("https://secretmanager.googleapis.com/v1/projects/example-project/secrets")));
  assert.equal(JSON.parse(requests.at(-1)[2]).payload.data, Buffer.from("new").toString("base64"));
  assert.throws(() => googleProvider({ project: "x", writer: "bad" }), { code: 503 });
});

test("an approval interrupted by a restart becomes Unknown and frees the secret", async (t) => {
  const h = harness(t);
  const item = await h.request("asker@example.invalid", update());
  let release;
  h.sm.hold = new Promise((resolve) => (release = resolve));
  const pending = h.decide("boss@example.invalid", item.id, "approve");
  await new Promise((resolve) => setImmediate(resolve));
  // A second process opens the same file while the first is mid-write.
  const restarted = createLiveRequests({
    filename: h.filename,
    provider: h.sm,
    tiers: () => new Map([[cfg, { tier: "config", services: ["example-web"] }]]),
    requesters: "asker@example.invalid",
    approvers: "boss@example.invalid",
  });
  t.after(() => restarted.close());
  const listing = await restarted.handle({
    path: "/api/secret-requests",
    method: "GET",
    email: "boss@example.invalid",
    current: () => true,
  });
  assert.equal(listing.requests[0].status, "Unknown");
  assert.equal(listing.unreadable, 0);
  assert.match(restarted.audit()[0].detail, /Interrupted/);
  h.sm.hold = null;
  release();
  await pending;
  // The first process's late result cannot overwrite the recorded outcome.
  assert.equal((await h.list()).requests[0].status, "Unknown");
});

test("unreadable versions are counted and provider errors carry a code", async (t) => {
  const h = harness(t);
  h.sm.latest = async () => {
    throw Object.assign(Error("Secret Manager denied"), { status: 403, code: 502 });
  };
  const listing = await h.list();
  assert.equal(listing.unreadable, 2);
  await assert.rejects(h.request("asker@example.invalid", update()), { code: 502 });
});
