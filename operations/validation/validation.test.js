import { test } from "node:test";
import assert from "node:assert/strict";
import { world, context } from "../../server/lab/sample.js";
import { views } from "./index.js";
function lab() {
  const db = world();
  return (id, values = {}, role = "operator", scope = "nd-dev") => {
    const c = context(db, role, scope);
    const op = views(c)
      .flatMap((v) => v.actions)
      .find((x) => x.id === id);
    if (!op.roles.includes(role))
      throw Object.assign(Error("Not allowed"), { code: 403 });
    const res = op.run(values);
    if (!op.readOnly)
      db.events.push({ scope, action: id, role, result: res.status });
    return res;
  };
}
test("role and service boundaries are exercised on same-named resources with different provider IDs", () => {
  const run = lab();
  const evidence = run("check-boundary", {
    account: "operator",
    plan: "Business",
    feature: "Private networking",
    setup: "Waitlisted",
  });
  assert.equal(evidence.facts.Entitlement, "Waitlisted");
  assert.equal(evidence.facts["Other project"], "Denied");
  assert.equal(evidence.facts["Allowed stages"], "2");
  assert.equal(
    run("check-boundary", {
      account: "viewer",
      plan: "Starter",
      feature: "Single sign-on",
      setup: "Enabled",
    }).facts.Entitlement,
    "Plan restricted",
  );
  assert.equal(
    run("check-boundary", {
      account: "admin",
      plan: "Enterprise",
      feature: "Single sign-on",
      setup: "Enabled",
    }).facts.Entitlement,
    "Enabled",
  );
  assert.equal(
    run("check-boundary", {
      account: "viewer",
      plan: "Enterprise",
      feature: "Private networking",
      setup: "Enabled",
    }).facts.Entitlement,
    "Role restricted",
  );
  assert.throws(() => run("check-boundary", {}, "viewer"), { code: 403 });
});
test("disposable rehearsal distinguishes contention, cancellation, failed reconciliation and retries", () => {
  const run = lab();
  const apply = (outcome, key = "op-one") => run("rehearse", { outcome, key });
  assert.throws(() => apply("Applied", "not ok"), { code: 400 });
  assert.throws(() => apply("Blocked dependency"), { code: 409 });
  assert.throws(() => apply("Access denied"), { code: 403 });
  assert.equal(apply("Delayed").status, "pending");
  assert.throws(() => apply("Applied", "op-two"), { code: 409 });
  assert.equal(
    run("resolve-drill", { decision: "Cancel" }).facts.Capacity,
    "1",
  );
  assert.equal(apply("Uncertain", "op-two").status, "unknown");
  assert.equal(apply("Applied", "op-three").facts.Capacity, "2");
  assert.equal(apply("Applied", "op-three").facts.Capacity, "2");
  assert.equal(apply("Delayed", "op-four").status, "pending");
  assert.equal(
    run("resolve-drill", { decision: "Reconcile" }).facts.Capacity,
    "3",
  );
});
test("the pilot requires rehearsal, independent approval and an explicit recovery test", () => {
  const run = lab();
  const check = {
    account: "viewer",
    plan: "Business",
    feature: "Single sign-on",
    setup: "Enabled",
  };
  assert.throws(() => run("pilot-start"), { code: 409 });
  run("check-boundary", check);
  run("rehearse", { outcome: "Applied", key: "phase-1" });
  assert.throws(() => run("pilot-start"), { code: 409 });
  run("rehearse", { outcome: "Delayed", key: "phase-2" });
  run("resolve-drill", { decision: "Cancel" });
  assert.equal(run("pilot-start").status, "pending");
  assert.throws(() => run("pilot-approve", { confirmed: true }), { code: 403 });
  assert.throws(() => run("pilot-approve", { confirmed: false }, "admin"));
  run("pilot-approve", { confirmed: true }, "admin");
  assert.equal(
    run("pilot-smoke", { response: "Errors" }).facts.Route,
    "Baseline",
  );
  assert.throws(() => run("pilot-approve", { confirmed: true }, "admin"), {
    code: 409,
  });
  run("pilot-start");
  run("pilot-approve", { confirmed: true }, "admin");
  assert.equal(
    run("pilot-smoke", { response: "Healthy" }).facts.Route,
    "Candidate",
  );
  assert.equal(run("pilot-undo").facts.Route, "Baseline");
  assert.throws(() => run("pilot-start", {}, "operator", "nd-prod"), {
    code: 403,
  });
});
