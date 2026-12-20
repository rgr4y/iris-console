import { test } from "node:test";
import assert from "node:assert/strict";
import { world, context } from "../../server/lab/sample.js";
import { createLab } from "../../server/lab/engine.js";
import { views } from "./index.js";

function fixture(db = world(), id = "nd-dev") {
  const ctx = context(db, "admin", id);
  const view = () => views(ctx).find((v) => v.id === "deployments");
  const action = (name) => view().actions.find((a) => a.id === name);
  const run = (name, values) => action(name).run(values);
  const open = (pr, branch = "feature/invoices", outcome = "ready") =>
    run("simulate-pull-request", { pr, branch, outcome });
  const configure = (enabled, rule = "default") =>
    run("set-preview-policy", { rule, enabled, lifetime: "24" });
  return { ctx, view, action, run, open, configure };
}
test("automatic previews match scoped branches at a path boundary and report the captured baseline", () => {
  const db = world(),
    dev = fixture(db),
    prod = fixture(db, "nd-prod"),
    acme = fixture(db, "ac-dev");
  dev.configure(true);
  prod.configure(false);
  acme.run("configure-preview", {
    branch: "fix",
    autoDelete: true,
    wildcard: false,
  });
  const event = { pr: "82", branch: "feature/invoices", outcome: "ready" };
  const review = dev.action("simulate-pull-request").preview(event);
  assert.equal(review.changes.Rule, "default");
  assert.equal(review.changes.Baseline, dev.ctx.scope.revision);
  assert.match(review.changes.Expiry, /24 hours/);
  assert.equal(dev.ctx.scope.previews, 0);
  dev.open("82");
  const snapshot = structuredClone(dev.ctx.state.delivery.previews[0]);
  assert.equal(snapshot.origin, "Automatic");
  assert.equal(snapshot.baseline, dev.ctx.scope.revision);
  assert.equal(
    Date.parse(snapshot.expiresAt),
    dev.ctx.state.runtime.clock + 86400000,
  );
  assert.match(dev.open("82").detail, /already|duplicate/i);
  assert.throws(() => dev.open("82", "feature/other"), /different branch/i);
  assert.deepEqual(dev.ctx.state.delivery.previews, [snapshot]);
  assert.match(dev.open("83", "featurex").detail, /no active rule/i);
  assert.match(prod.open("82").detail, /no active rule/i);
  assert.match(acme.open("82").detail, /no active rule/i);
  assert.equal(prod.ctx.scope.previews, 0);
  assert.equal(acme.ctx.scope.previews, 0);
  dev.run("create-preview", { pr: "83", hostname: "ready", rule: "default" });
  assert.equal(dev.ctx.state.delivery.previews[1].origin, "Manual");
  assert.equal(dev.ctx.scope.previews, 2);
  dev.run("close-preview", { pr: "82" });
  assert.equal(dev.ctx.scope.previews, 1);
  assert.match(dev.open("82").detail, /closed/i);
  assert.match(JSON.stringify(dev.view().sections), /Preview removed/);
});
test("the most specific enabled automation wins and close respects the captured cleanup policy", () => {
  const f = fixture();
  const rule = f.action("create-preview-rule");
  const defaults = Object.fromEntries(
    rule.fields.map((field) => [field.key, field.value]),
  );
  rule.run({
    ...defaults,
    name: "invoices",
    branch: "feature/invoices",
    database: "shared",
    autoDelete: false,
  });
  f.open("81", "feature/invoices/rounding");
  const p = f.ctx.state.delivery.previews[0];
  assert.equal(p.rule, "invoices");
  assert.equal(p.database, "shared");
  f.configure(false, "invoices");
  f.open("82", "feature/invoices/rounding");
  assert.equal(f.ctx.state.delivery.previews[1].rule, "default");
  f.run("close-preview", { pr: "81" });
  assert.equal(f.ctx.scope.previews, 2);
  assert.match(JSON.stringify(f.view().sections), /retained by policy/i);
});
test("failed provisioning can be retried only while the PR is open, eligible and in a running environment", () => {
  const f = fixture();
  const result = f.open("87", "feature/tax", "failed");
  assert.equal(result.status, "partial");
  assert.equal(f.ctx.scope.previews, 0);
  f.configure(false);
  assert.throws(() => f.run("retry-preview", { pr: "87" }), /no active rule/i);
  f.configure(true);
  f.ctx.scope.status = "Stopped";
  assert.throws(() => f.run("retry-preview", { pr: "87" }), /stopped/i);
  f.ctx.scope.status = "Running";
  f.run("retry-preview", { pr: "87" });
  assert.equal(f.ctx.scope.previews, 1);
  assert.throws(() => f.run("retry-preview", { pr: "87" }), /retry/i);
  f.open("88", "feature/tax", "failed");
  f.run("close-preview", { pr: "88" });
  assert.throws(() => f.run("retry-preview", { pr: "88" }), /retry|closed/i);
  assert.equal(f.ctx.scope.previews, 1);
});
test("expiry cleanup uses the sandbox clock, leaves unrelated previews intact and records the outcome", () => {
  const f = fixture();
  f.configure(true);
  f.open("71");
  f.ctx.state.runtime.clock += 60000;
  f.open("72");
  assert.ok(f.action("expire-previews").disabled);
  f.ctx.state.runtime.clock += 86400000 - 60000;
  assert.deepEqual(
    f.action("expire-previews").preview({}).changes["Expired pull requests"],
    ["71"],
  );
  f.run("expire-previews", {});
  assert.equal(f.ctx.scope.previews, 1);
  assert.equal(f.ctx.state.delivery.previews[0].pr, "72");
  assert.match(JSON.stringify(f.view().sections), /Expired and removed/);
  assert.throws(() => f.open("007"), /pull request/i);
  assert.throws(() => f.open("77", "feature/../other"), /branch/i);
});
test("a simulated event requires a managing role and a fresh review in the original environment", () => {
  const lab = createLab();
  const path = (part) => new URL("http://fixture.invalid/api/lab" + part);
  const review = (role, pr) =>
    lab(
      "POST",
      path("/review"),
      {
        scope: "nd-dev",
        role,
        action: "simulate-pull-request",
        values: { pr, branch: "feature/docs", outcome: "ready" },
      },
      "1",
    );
  assert.throws(() => review("viewer", "74"), { code: 403 });
  const draft = review("operator", "76");
  const another = review("operator", "77");
  const apply = (id, scope = "nd-dev") =>
    lab("POST", path("/apply"), { id, scope, role: "operator" }, "1");
  assert.throws(() => apply(draft.id, "nd-prod"), { code: 403 });
  assert.equal(apply(draft.id).status, "verified");
  assert.throws(() => apply(another.id), { code: 409 });
  assert.equal(
    lab("GET", path("?role=operator&scope=nd-dev")).scope.previews,
    1,
  );
});

test("preview hosts and verification remain isolated across scopes and readiness transitions", () => {
  const db = world(),
    dev = fixture(db),
    acme = fixture(db, "ac-dev");
  for (const f of [dev, acme]) {
    f.run("configure-preview", {
      branch: "feature",
      wildcard: true,
      autoDelete: true,
    });
    f.run("create-preview", { pr: "42", hostname: "ready", rule: "default" });
  }
  const p = dev.ctx.state.delivery.previews[0],
    other = acme.ctx.state.delivery.previews[0];
  assert.notEqual(p.base, other.base);
  assert.match(p.base, /^https:\/\/pr-42-[a-f0-9]+\.preview\.example\.test$/);
  dev.run("verify-preview-host", { pr: "42", host: "base", outcome: "ready" });
  dev.run("verify-preview-host", {
    pr: "42",
    host: "tenant",
    outcome: "ready",
  });
  const check = dev.run("verify-preview-host", {
    pr: "42",
    host: "deeper",
    outcome: "failed",
  });
  assert.equal(p.baseStatus, "HTTPS verified");
  assert.equal(p.tenant, "HTTPS verified");
  assert.equal(p.deeperStatus, "Correctly refused");
  assert.match(JSON.stringify(check), /Correctly refused/);
  dev.run("verify-preview-host", {
    pr: "42",
    host: "deeper",
    outcome: "ready",
  });
  assert.equal(p.review, "Escalate deeper hostname");
  dev.run("set-preview-host", { pr: "42", outcome: "failed" });
  assert.equal(p.tenant, undefined);
  assert.equal(p.deeperStatus, undefined);
  assert.equal(p.review, undefined);
  assert.equal(p.baseStatus, "HTTPS verified");
  dev.run("set-preview-host", { pr: "42", outcome: "ready" });
  dev.run("verify-preview-host", {
    pr: "42",
    host: "tenant",
    outcome: "failed",
  });
  assert.equal(p.tenant, "Verification failed");
  dev.run("close-preview", { pr: "42" });
  assert.equal(acme.ctx.state.delivery.previews.length, 1);
});

test("snapshot shows current deeper evidence and clears stale escalation", () => {
  const lab = createLab();
  const url = (part = "") => new URL("http://fixture.invalid/api/lab" + part);
  const snapshot = () => lab("GET", url("?role=admin&scope=nd-dev"));
  const run = (action, values) => {
    const draft = lab(
      "POST",
      url("/review"),
      { role: "admin", scope: "nd-dev", action, values },
      String(snapshot().version),
    );
    return lab(
      "POST",
      url("/apply"),
      { role: "admin", scope: "nd-dev", id: draft.id },
      String(snapshot().version),
    );
  };
  const details = () =>
    snapshot()
      .views.find((v) => v.id === "deployments")
      .sections.find((s) => s.title === "Preview environments").rows[0].details;
  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: true,
  });
  run("create-preview", { pr: "42", hostname: "ready", rule: "default" });
  run("verify-preview-host", { pr: "42", host: "deeper", outcome: "ready" });
  assert.equal(details().review, "Escalate deeper hostname");
  run("verify-preview-host", { pr: "42", host: "deeper", outcome: "failed" });
  assert.equal(details().deeperStatus, "Correctly refused");
  assert.equal(details().review, "None");
  run("set-preview-host", { pr: "42", outcome: "pending" });
  assert.equal(details().deeperStatus, "Not checked");
});
