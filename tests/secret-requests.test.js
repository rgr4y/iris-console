import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspace } from "../server/workspace.js";

function harness() {
  let clock = Date.parse("2026-12-21T12:00:00Z");
  const dispatch = createWorkspace({ ephemeral: true, now: () => clock });
  const call = (actor, method, path, body = {}) => {
    try {
      const version = String(
        dispatch("GET", new URL("http://x/api/session"), {}, "admin").version,
      );
      return dispatch(method, new URL("http://x" + path), body, actor, version);
    } catch (error) {
      return { error: error.message, code: error.code };
    }
  };
  return {
    call,
    list: (actor = "admin") => call(actor, "GET", "/api/secret-requests"),
    request: (actor, body) => call(actor, "POST", "/api/secret-requests", body),
    decide: (actor, id, decision, body = { confirm: true }) =>
      call(actor, "POST", "/api/secret-requests/" + id + "/" + decision, body),
    reveal: (id, version) =>
      call("admin", "POST", "/api/secrets/" + id + "/reveal", { version }),
    advance: (ms) => (clock += ms),
    audit: () =>
      dispatch("GET", new URL("http://x/api/session"), {}, "admin").audit,
  };
}

const config = "notarydash-prod-cfg-sms-dev";
const update = (value = "true\n", reason = "Enable SMS dev mode for QA") => ({
  kind: "update",
  secret: config,
  baseVersion: 1,
  value,
  reason,
});

test("permissions: only requesters can ask and only approvers can decide", () => {
  const h = harness();
  assert.equal(h.list("alex").code, 403);
  assert.equal(h.list("lee").code, 403);
  assert.equal(h.request("alex", update()).code, 403);
  const item = h.request("sam", update());
  assert.equal(item.status, "Pending");
  assert.equal(h.decide("sam", item.id, "approve").code, 403);
  assert.deepEqual(
    h.list("sam").requests.map((entry) => entry.id),
    [item.id],
  );
});

test("an approved config update becomes the next version with an audit trail", () => {
  const h = harness();
  const item = h.request("sam", update());
  assert.equal(item.tier, "config");
  assert.match(item.proposed, /^sha256:[0-9a-f]{12}$/);
  assert.equal("values" in item, false, "requesters never get values back");
  const pending = h.list().requests[0];
  assert.deepEqual(pending.values, { current: "false\n", proposed: "true\n" });
  assert.equal(h.reveal(config, 2).code, 404, "no version before approval");

  assert.equal(h.decide("admin", item.id, "approve", {}).code, 400);
  const done = h.decide("admin", item.id, "approve", {
    confirm: true,
    note: "OK for this week",
  });
  assert.equal(done.status, "Approved");
  assert.equal(done.appliedVersion, 2);
  assert.equal(done.decidedBy, "admin");
  assert.equal("values" in done, false);
  assert.equal(h.reveal(config, 2).value, "true\n");
  assert.equal(h.decide("admin", item.id, "deny").code, 409);
  assert.deepEqual(
    h.audit().slice(0, 2).map((entry) => [entry.status, entry.actor, entry.target]),
    [
      ["Approved", "admin", config],
      ["Requested", "sam", config],
    ],
  );
  assert.match(h.audit()[0].detail, /requested by sam · OK for this week/);
});

test("approvers cannot decide their own requests", () => {
  const h = harness();
  const item = h.request("admin", update());
  assert.equal(h.decide("admin", item.id, "approve").code, 403);
  assert.equal(h.decide("admin", item.id, "deny").code, 403);
});

test("secret-tier requests show a fingerprint, never the value", () => {
  const h = harness();
  const item = h.request("sam", {
    kind: "update",
    secret: "notarydash-prod-gemini-api-key",
    baseVersion: 1,
    value: "synthetic-rotated-key",
    reason: "Rotate after exposure",
  });
  assert.equal(item.tier, "secret");
  const pending = h.list().requests[0];
  assert.equal("values" in pending, false);
  assert.equal(JSON.stringify(pending).includes("synthetic-rotated-key"), false);
});

test("deny destroys the proposal and leaves the secret unchanged", () => {
  const h = harness();
  const item = h.request("sam", update());
  const denied = h.decide("admin", item.id, "deny", { note: "Not now" });
  assert.equal(denied.status, "Denied");
  assert.equal("proposed" in denied, false);
  assert.equal(h.reveal(config, 2).code, 404);
  assert.equal(h.reveal(config, 1).value, "false\n");
});

test("one pending request per secret, and stale or expired requests cannot apply", () => {
  const h = harness();
  const first = h.request("sam", update());
  assert.equal(h.request("sam", update("maybe\n")).code, 409);
  assert.equal(h.request("sam", update("false\n")).code, 409);
  h.advance(72 * 3600 * 1000);
  assert.equal(h.list().requests[0].status, "Expired");
  assert.equal(h.decide("admin", first.id, "approve").code, 409);

  const second = h.request("sam", update("true\n"));
  assert.equal(second.status, "Pending");
  assert.equal(h.request("sam", { ...update(), baseVersion: 0 }).code, 409);
});

test("adding a key validates the name, tier and services before it exists", () => {
  const h = harness();
  const add = (patch) =>
    h.request("sam", {
      kind: "add",
      secret: "notarydash-prod-cfg-new-flag",
      tier: "config",
      value: "on\n",
      services: ["notarydash-queue", "notarydash-web"],
      reason: "New feature flag",
      ...patch,
    });
  assert.equal(add({ secret: "Bad Name" }).code, 400);
  assert.equal(add({ tier: "public" }).code, 400);
  assert.equal(add({ services: ["notarydash-www"] }).code, 400);
  assert.equal(add({ services: [] }).code, 400);
  assert.equal(add({ secret: config }).code, 409);
  const item = add();
  assert.deepEqual(item.services, ["notarydash-queue", "notarydash-web"]);
  assert.equal(h.call("admin", "GET", "/api/secrets/notarydash-prod-cfg-new-flag").code, 404);
  const done = h.decide("admin", item.id, "approve");
  assert.equal(done.appliedVersion, 1);
  assert.equal(h.reveal("notarydash-prod-cfg-new-flag", 1).value, "on\n");
  assert.equal(
    h.list().secrets.find((entry) => entry.id === "notarydash-prod-cfg-new-flag").tier,
    "config",
  );
  assert.match(h.audit()[0].detail, /to notarydash-queue, notarydash-web/);
});

test("requests stay in the isolated fixture", () => {
  const dispatch = createWorkspace({});
  assert.throws(
    () => dispatch("GET", new URL("http://x/api/secret-requests"), {}, "admin", "1"),
    /Isolated fixture required/,
  );
});
