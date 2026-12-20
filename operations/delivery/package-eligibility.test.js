import { test } from "node:test";
import assert from "node:assert/strict";
import { createLab } from "../../server/lab/engine.js";
import { world, context } from "../../server/lab/sample.js";
import { views } from "./index.js";

const build = {
  branch: "main",
  root: ".",
  output: "",
  packages: "image-tools",
  automatic: true,
};
const deploy = { commit: "main", outcome: "success" };
const action = (ctx, id) =>
  views(ctx)[0].actions.find((entry) => entry.id === id);

test("runtime dependency inspection follows fixture pushes in the selected environment", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const check = (ctx) => action(ctx, "check-dependency").run({}).detail;
  assert.match(check(dev), /disabled/i);
  for (const version of ["missing", "outdated", "satisfied"]) {
    action(dev, "set-dependency").run({ feature: true, version });
    assert.match(check(dev), new RegExp(version));
    assert.match(check(prod), /disabled/i);
  }
  action(dev, "set-dependency").run({ feature: false, version: "missing" });
  assert.match(check(dev), /disabled/i);
});

test("manual and automatic deployments block an ineligible staged package and keep it pending", () => {
  const ctx = context(world(), "admin", "nd-dev");
  const run = (id, values) => action(ctx, id).run(values);
  run("configure-build", { ...build, packages: "none" });
  run("start-deployment", deploy);
  run("configure-build", build);
  const traffic = { ...ctx.state.traffic };
  const pending = [...ctx.state.pending];
  run("set-package-eligibility", { eligible: false });
  for (const [id, values] of [
    ["start-deployment", deploy],
    ["push-deployment", { branch: "main" }],
  ]) {
    assert.throws(() => action(ctx, id).preview(values), /eligible/i);
    assert.throws(() => run(id, values), /eligible/i);
  }
  assert.match(
    JSON.stringify(action(ctx, "review-staged-deployment").preview()),
    /eligible/i,
  );
  assert.deepEqual(ctx.state.traffic, traffic);
  assert.deepEqual(ctx.state.pending, pending);
  assert.equal(ctx.state.delivery.appliedConfig.packages, "none");
  run("set-package-eligibility", { eligible: true });
  assert.equal(
    run("push-deployment", { branch: "main" }).title,
    "Deployment succeeded",
  );
  assert.equal(ctx.state.delivery.appliedConfig.packages, "image-tools");
});

test("reconciliation checks the queued package and preserves newer pending work", () => {
  const ctx = context(world(), "admin", "nd-dev");
  const run = (id, values) => action(ctx, id).run(values);
  run("configure-build", build);
  run("start-deployment", { ...deploy, outcome: "queued" });
  const revision = ctx.state.delivery.releases[0].revision;
  run("configure-build", { ...build, packages: "none" });
  run("set-package-eligibility", { eligible: false });
  const traffic = { ...ctx.state.traffic };
  const pending = [...ctx.state.pending];
  const values = { revision, outcome: "success" };
  assert.throws(
    () => action(ctx, "reconcile-deployment").preview(values),
    /eligible/i,
  );
  assert.throws(() => run("reconcile-deployment", values), /eligible/i);
  assert.deepEqual(ctx.state.traffic, traffic);
  assert.deepEqual(ctx.state.pending, pending);
  run("set-package-eligibility", { eligible: true });
  run("reconcile-deployment", values);
  assert.equal(ctx.state.delivery.appliedConfig.packages, "image-tools");
  assert.deepEqual(ctx.state.pending, pending);
});

test("eligibility changes invalidate API drafts and viewers cannot submit deployments", () => {
  const lab = createLab();
  const url = (suffix) => new URL("http://test.invalid/api/lab" + suffix);
  const identity = { role: "admin", scope: "nd-dev" };
  const version = () =>
    String(lab("GET", url("?role=admin&scope=nd-dev")).version);
  const review = (action, values, role = "admin") =>
    lab(
      "POST",
      url("/review"),
      { ...identity, role, action, values },
      version(),
    );
  const apply = ({ id }) =>
    lab("POST", url("/apply"), { ...identity, id }, version());
  apply(review("configure-build", build));
  const draft = review("start-deployment", deploy);
  apply(review("set-package-eligibility", { eligible: false }));
  assert.throws(() => apply(draft), /review/i);
  assert.throws(() => review("start-deployment", deploy), /eligible/i);
  assert.throws(() => review("start-deployment", deploy, "viewer"), /outside/i);
  apply(review("set-package-eligibility", { eligible: true }));
  assert.equal(
    apply(review("start-deployment", deploy)).title,
    "Deployment succeeded",
  );
});

test("reused and promoted artifacts retain their package requirement across environments", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const run = (ctx, id, values) => action(ctx, id).run(values);
  run(dev, "configure-build", build);
  run(dev, "start-deployment", deploy);
  const revision = dev.scope.revision;
  run(dev, "configure-build", { ...build, packages: "none" });
  run(dev, "set-package-eligibility", { eligible: false });
  assert.throws(() => run(dev, "redeploy", { revision }), /eligible/i);
  run(dev, "promote-image", { revision, target: "nd-prod" });
  run(prod, "set-package-eligibility", { eligible: false });
  const values = { source: "nd-dev", outcome: "queued" };
  assert.throws(
    () => action(prod, "accept-promotion").preview(values),
    /eligible/i,
  );
  assert.throws(() => run(prod, "accept-promotion", values), /eligible/i);
  run(prod, "set-package-eligibility", { eligible: true });
  run(prod, "accept-promotion", values);
  const promoted = prod.state.delivery.releases[0].revision;
  run(prod, "set-package-eligibility", { eligible: false });
  assert.throws(
    () =>
      run(prod, "reconcile-deployment", {
        revision: promoted,
        outcome: "success",
      }),
    /eligible/i,
  );
});

test("a package-free queued release can finish while a newer ineligible package stays staged", () => {
  const ctx = context(world(), "admin", "nd-dev");
  const run = (id, values) => action(ctx, id).run(values);
  run("configure-build", { ...build, packages: "none" });
  run("start-deployment", { ...deploy, outcome: "queued" });
  const revision = ctx.state.delivery.releases[0].revision;
  run("configure-build", build);
  run("set-package-eligibility", { eligible: false });
  const pending = [...ctx.state.pending];
  run("reconcile-deployment", { revision, outcome: "success" });
  assert.equal(ctx.scope.revision, revision);
  assert.equal(ctx.state.delivery.appliedConfig.packages, "none");
  assert.deepEqual(ctx.state.pending, pending);
});

test("saved group redeploy and rollback cannot route traffic to an ineligible packaged artifact", () => {
  const ctx = context(world(), "admin", "nd-dev");
  const run = (id, values) => action(ctx, id).run(values);
  const groupAction = (id) =>
    views(ctx)
      .find((view) => view.id === "redeploy-groups")
      .actions.find((entry) => entry.id === id);
  run("configure-build", build);
  run("start-deployment", deploy);
  const revision = ctx.scope.revision;
  groupAction("configure-redeploy-group").run({
    target0: true,
    target1: false,
  });
  run("set-package-eligibility", { eligible: false });
  const group = groupAction("redeploy-saved-group");
  const values = { outcome: "healthy" };
  assert.throws(() => group.preview(values), /eligible/i);
  assert.throws(() => group.run(values), /eligible/i);
  run("configure-build", { ...build, packages: "none" });
  run("start-deployment", deploy);
  const traffic = { ...ctx.state.traffic };
  const rollback = action(ctx, "rollback-traffic");
  assert.throws(
    () => rollback.preview({ revision, compatible: true }),
    /eligible/i,
  );
  assert.throws(
    () => rollback.run({ revision, compatible: true }),
    /eligible/i,
  );
  assert.deepEqual(ctx.state.traffic, traffic);
});

test("legacy promotions require verifiable package metadata before target review or deployment", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const run = (ctx, id, values) => action(ctx, id).run(values);
  run(dev, "configure-build", build);
  run(dev, "start-deployment", deploy);
  const values = { revision: dev.scope.revision, target: "nd-prod" };
  run(dev, "promote-image", values);
  const promotion = dev.org.delivery.promotions[0];
  delete promotion.artifactPackage;
  run(prod, "set-package-eligibility", { eligible: false });
  const traffic = { ...prod.state.traffic };
  const accept = action(prod, "accept-promotion");
  const target = { source: "nd-dev", outcome: "success" };
  assert.throws(() => accept.preview(target), /restage the promotion/i);
  assert.throws(() => accept.run(target), /restage the promotion/i);
  assert.deepEqual(prod.state.traffic, traffic);
  assert.equal(promotion.status, "Awaiting target deployment");
  run(dev, "promote-image", values);
  assert.throws(() => accept.run(target), /eligible/i);
});

test("legacy queued reused artifacts cannot use target settings as artifact evidence", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const run = (ctx, id, values) => action(ctx, id).run(values);
  run(dev, "configure-build", build);
  run(dev, "start-deployment", deploy);
  run(dev, "promote-image", {
    revision: dev.scope.revision,
    target: "nd-prod",
  });
  run(prod, "accept-promotion", { source: "nd-dev", outcome: "queued" });
  const queued = prod.state.delivery.releases[0];
  delete queued.artifactPackage;
  run(prod, "set-package-eligibility", { eligible: false });
  const values = { revision: queued.revision, outcome: "success" };
  assert.throws(
    () => action(prod, "reconcile-deployment").preview(values),
    /package metadata/i,
  );
  assert.throws(
    () => run(prod, "reconcile-deployment", values),
    /package metadata/i,
  );
  assert.equal(queued.status, "Queued");
});
