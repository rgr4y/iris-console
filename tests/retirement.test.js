import test from "node:test";
import assert from "node:assert/strict";
import { createLab } from "../server/lab/engine.js";

const url = (path, query = {}) =>
  new URL(`http://lab.test/api/lab${path}?${new URLSearchParams(query)}`);

function scenario() {
  const lab = createLab();
  const get = (scope = "nd-dev", role = "admin") =>
    lab("GET", url("", { role, scope }));
  const view = (id, scope, role) =>
    get(scope, role).views.find((item) => item.id === id);
  const act = (action, overrides = {}, scope = "nd-dev", role = "admin") => {
    const state = get(scope, role);
    const operation = state.views
      .flatMap((item) => item.actions)
      .find((item) => item.id === action);
    assert.ok(operation, action);
    const values = Object.fromEntries(
      operation.fields.map((field) => [
        field.key,
        overrides[field.key] ?? field.value,
      ]),
    );
    for (const field of operation.fields) {
      if (field.when && values[field.when.key] !== field.when.value)
        delete values[field.key];
    }
    const version = String(state.version);
    const { id } = lab(
      "POST",
      url("/review"),
      { role, scope, action, values },
      version,
    );
    return lab("POST", url("/apply"), { role, scope, id }, version);
  };
  const stage = (name) => act("new-stage", { name }).links[0].scope;
  const retire = (id) => act("remove-stage", { target: id, confirmation: id });
  const stop = (id) => act("runtime-environment-lifecycle", {}, id);
  const deploy = (id = "nd-dev") => act("start-deployment", {}, id);
  return { act, get, view, stage, retire, stop, deploy };
}

test("AUD-011 and AUD-055: retirement releases a private bucket without exposing another tenant", () => {
  const { act, get, view, stage, retire } = scenario();
  const id = stage("retire-bucket");
  act("bucket-new", { name: "retirement-private-bucket" });
  act("dependency-stage", { resource: "retirement-private-bucket" }, id);
  act("dependency-apply", {}, id);
  retire(id);
  assert.throws(() => get(id), { code: 403 });
  assert.equal(
    act("dependency-stage", { resource: "retirement-private-bucket" }).status,
    "pending",
  );
  assert.ok(
    !JSON.stringify(get("ac-dev")).includes("retirement-private-bucket"),
  );
  assert.throws(() => get("ac-dev", "operator"), { code: 403 });
  assert.ok(
    view("resources")
      .sections.flatMap((section) => section.rows)
      .some((row) => row.id === "retirement-private-bucket"),
  );
});

test("AUD-091: retirement releases a gateway key but active consumers protect it", () => {
  const { act, view, stage, retire, stop, deploy } = scenario();
  const id = stage("retire-gateway");
  act("set-fixture-gateway-entitlement", { entitlement: "Enabled" });
  const key = act("stage-fixture-gateway-key").facts["Staged key"];
  deploy();
  act("stage-fixture-gateway-key", { key }, id);
  deploy(id);
  assert.throws(() => act("revoke-fixture-gateway-key", { key }), {
    code: 409,
  });
  act("stage-fixture-gateway-detach");
  deploy();
  stop(id);
  retire(id);
  act("revoke-fixture-gateway-key", { key });
  assert.ok(
    view("model-gateway")
      .sections.flatMap((section) => section.rows)
      .some((row) => row.id === key),
  );
});

test("AUD-041: a verified hostname becomes available after its environment retires", () => {
  const { act, get, view, stage, retire, stop, deploy } = scenario();
  const id = stage("retire-domain");
  const host = "retirement.example.test";
  deploy(id);
  act("attach-host", { host }, id);
  for (const stageName of [
    "Proof matched",
    "DNS propagated",
    "Certificate ready",
  ])
    act("verify-host", { host, stage: stageName }, id);
  assert.equal(
    view("domains", id).sections[0].rows.find((row) => row.id === host).status,
    "Connected",
  );
  assert.throws(() => act("attach-host", { host }), { code: 409 });
  stop(id);
  retire(id);
  assert.throws(() => get(id), { code: 403 });
  assert.ok(!view("domains").sections[0].rows.some((row) => row.id === host));
  assert.equal(act("attach-host", { host }).status, "pending");
});

test("AUD-055: a surviving bucket consumer still requires sharing confirmation", () => {
  const { act, stage, retire } = scenario();
  const retired = stage("bucket-retired");
  const surviving = stage("bucket-surviving");
  act("bucket-new", { name: "retirement-shared-bucket" });
  act("dependency-stage", { resource: "retirement-shared-bucket" }, surviving);
  act("dependency-apply", {}, surviving);
  act(
    "dependency-stage",
    { resource: "retirement-shared-bucket", share: true },
    retired,
  );
  act("dependency-apply", {}, retired);
  retire(retired);
  assert.throws(
    () => act("dependency-stage", { resource: "retirement-shared-bucket" }),
    { code: 409 },
  );
  assert.equal(
    act("dependency-stage", {
      resource: "retirement-shared-bucket",
      share: true,
    }).status,
    "pending",
  );
});

for (const outcome of ["success", "failed", "cancel"]) {
  test(`retired sender owner preserves a queued consumer through ${outcome}`, () => {
    const { act, view, stage, retire, stop, deploy } = scenario();
    const owner = stage("captured-mail-owner");
    act("connect-fixture-mail-provider", { connection: "Connected" });
    act("register-fixture-sender-domain", {}, owner);
    for (const record of ["DKIM", "SPF", "Return path"])
      act("verify-fixture-sender-dns", { record }, owner);
    const key = act("stage-fixture-email-sender", {}, owner).facts[
      "Staged key"
    ];
    deploy(owner);
    act("stage-fixture-email-sender", { key });
    act("start-deployment", { outcome: "queued" });
    act("stage-fixture-email-detach");
    stop(owner);
    retire(owner);
    if (outcome === "cancel") act("cancel-deployment");
    else act("reconcile-deployment", { outcome });
    const mail = view("transactional-email");
    if (outcome === "success") {
      assert.equal(mail.facts["Effective key"], key);
      const records = mail.sections.find(
        (section) => section.title === "Sender domains",
      ).rows;
      assert.equal(records.length, 3);
      assert.ok(records.every((record) => record.status === "Verified"));
      assert.equal(act("test-fixture-email-delivery").status, "verified");
      deploy();
    } else {
      assert.equal(mail.facts["Effective key"], "None");
      assert.equal(
        mail.sections.find((section) => section.title === "Sender domains").rows
          .length,
        0,
      );
    }
    act("register-fixture-sender-domain");
    assert.throws(() => act("stage-fixture-email-sender"), { code: 409 });
  });
}
