import { test } from "node:test";
import assert from "node:assert/strict";
import { sample, world, context } from "../../server/lab/sample.js";
import { views } from "./index.js";
import { views as runtimeViews } from "../runtime/index.js";
import { createLab } from "../../server/lab/engine.js";
const setup = () => {
  const c = sample();
  const v = () => views(c).find((x) => x.id === "deployments");
  const run = (id, data = {}) =>
    v()
      .actions.find((a) => a.id === id)
      .run(data);
  return { c, v, run };
};
test("deployments preserve serving traffic through failed, canceled, stopped runs", () => {
  const { c, run } = setup();
  const before = c.scope.revision;
  run("start-deployment", { commit: "main", outcome: "build-failure" });
  assert.equal(c.scope.revision, before);
  run("start-deployment", { commit: "main", outcome: "queued" });
  run("cancel-deployment", {});
  assert.equal(c.scope.revision, before);
  c.scope.status = "Stopped";
  assert.throws(() =>
    run("start-deployment", { commit: "main", outcome: "success" }),
  );
});
test("staged configuration is applied by a successful release only", () => {
  const { c, run } = setup();
  run("configure-build", {
    branch: "main",
    root: "apps/web",
    output: "dist",
    packages: "none",
    automatic: true,
  });
  assert.ok(c.state.pending.length);
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.pending.length, 0);
  assert.ok(c.state.applied.length);
});
test("rollback checks compatibility and routes the selected revision", () => {
  const { c, run } = setup();
  run("start-deployment", { commit: "main", outcome: "success" });
  let old = c.state.delivery.releases[1].revision;
  run("rollback-traffic", { revision: old, compatible: true });
  assert.equal(c.state.traffic[old], 100);
  assert.throws(() =>
    run("rollback-traffic", { revision: "unknown", compatible: true }),
  );
});
test("preview lifecycle and hostname failures preserve base URL", () => {
  const { c, run } = setup();
  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: true,
  });
  run("create-preview", { pr: "42", hostname: "failed", rule: "default" });
  let p = c.state.delivery.previews[0];
  assert.equal(p.hostname, "failed");
  assert.ok(p.base);
  run("close-preview", { pr: "42" });
  assert.equal(c.state.delivery.previews.length, 0);
});
test("roles and invalid references are explicit", () => {
  const { v, run } = setup();
  assert.deepEqual(v().actions.find((x) => x.id === "start-deployment").roles, [
    "admin",
    "operator",
  ]);
  assert.throws(() => run("redeploy", { revision: "missing" }));
});
test("cutover planning and review exclude the current service region", () => {
  const { c, v, run } = setup();
  c.scope.region = "us-east1";
  c.scope.resource = "projects/notarydash/locations/us-east1/services/portal";
  const before = structuredClone(c.scope);
  const traffic = structuredClone(c.state.traffic);
  const plan = v().actions.find((a) => a.id === "plan-cutover");
  const target = plan.fields.find((f) => f.key === "target");
  assert.equal(target.value, "us-central1");
  assert.deepEqual(
    target.options.map((option) => option.value),
    ["us-central1"],
  );
  const inputs = {
    target: "us-east1",
    database: true,
    dependencies: true,
    smoke: true,
  };
  assert.throws(() => plan.preview(inputs), /source region/i);
  assert.throws(() => run("plan-cutover", inputs), /source region/i);
  assert.throws(
    () => run("plan-cutover", { ...inputs, target: "invalid" }),
    /available region/i,
  );
  assert.equal(c.state.delivery.cutover, undefined);
  assert.deepEqual(c.scope, before);
  assert.deepEqual(c.state.traffic, traffic);

  const crossRegion = { ...inputs, target: target.value };
  const review = plan.preview(crossRegion);
  assert.equal(
    review.target,
    "projects/notarydash/locations/us-central1/services/portal",
  );
  run("plan-cutover", crossRegion);
  assert.equal(c.state.delivery.cutover.destination, review.target);
  assert.equal(c.state.delivery.cutover.source, before.resource);

  c.scope.project = "acme-labs";
  assert.throws(() => plan.preview(crossRegion), /source service/i);
  assert.throws(() => run("plan-cutover", crossRegion), /source service/i);
});

test("cutover rejects stale or invalid plans before review, routing, or cleanup", () => {
  for (const step of ["route", "cleanup"]) {
    const { c, v, run } = setup();
    run("plan-cutover", {
      target: "us-east1",
      database: true,
      dependencies: true,
      smoke: true,
    });
    for (const prior of [
      "provision",
      "migrate",
      "smoke",
      ...(step === "cleanup" ? ["route"] : []),
    ]) {
      run("advance-cutover", { step: prior, outcome: "success" });
    }
    const valid = structuredClone(c.state.delivery.cutover);
    const before = structuredClone(c.scope);
    const traffic = structuredClone(c.state.traffic);
    for (const stale of [
      { ...valid, target: c.scope.region, destination: valid.source },
      { ...valid, source: valid.source + "-old" },
      { ...valid, target: "us-central1" },
      {
        ...valid,
        destination: valid.destination.replace("/notarydash/", "/acme-labs/"),
      },
      { ...valid, destination: valid.source },
    ]) {
      c.state.delivery.cutover = stale;
      const snapshot = structuredClone(stale);
      const advance = v().actions.find((a) => a.id === "advance-cutover");
      const inputs = { step, outcome: "success" };
      assert.throws(() => advance.preview(inputs), /region|identities/i);
      assert.throws(() => run("advance-cutover", inputs), /region|identities/i);
      assert.deepEqual(c.state.delivery.cutover, snapshot);
      assert.deepEqual(c.scope, before);
      assert.deepEqual(c.state.traffic, traffic);
    }
    c.state.delivery.cutover = valid;
    const advance = v().actions.find((a) => a.id === "advance-cutover");
    assert.equal(
      advance.preview({ step, outcome: "success" }).target,
      valid.destination,
    );
    run("advance-cutover", { step, outcome: "failed" });
    assert.equal(valid.lastFailure, step + " failed");
    assert.deepEqual(c.scope, before);
    assert.deepEqual(c.state.traffic, traffic);
    run("advance-cutover", { step, outcome: "success" });
    assert.equal(
      valid.status,
      step === "route" ? "Traffic moved" : "Cleanup scheduled",
    );
    assert.equal(valid.lastFailure, "");
  }
});
test("cutover prerequisites and recovery remain explicit", () => {
  const { c, run } = setup();
  assert.throws(() =>
    run("plan-cutover", {
      target: "us-east1",
      database: false,
      dependencies: true,
      smoke: true,
    }),
  );
  run("plan-cutover", {
    target: "us-east1",
    database: true,
    dependencies: true,
    smoke: true,
  });
  assert.equal(c.state.delivery.cutover.status, "Ready for review");
  assert.equal(c.scope.region, "us-west1");
  run("recover-path", { store: "cache" });
  assert.equal(c.state.delivery.pathRecovered, true);
});
test("dependency checks use repository state and promote only verified images", () => {
  const { run } = setup();
  run("set-dependency", { feature: true, version: "missing" });
  assert.match(
    run("check-dependency").detail,
    /missing/i,
  );
  run("set-dependency", { feature: false, version: "missing" });
  assert.match(
    run("check-dependency").detail,
    /disabled/i,
  );
  assert.throws(() =>
    run("promote-image", { revision: "missing", target: "nd-prod" }),
  );
});
test("shared traffic is the source of serving truth and post-deploy failure does not undo routing", () => {
  const { c, v, run } = setup();
  run("start-deployment", { commit: "main", outcome: "post-failure" });
  let r = c.state.delivery.releases[0];
  assert.equal(c.state.traffic[r.revision], 100);
  assert.equal(r.post, "Failed");
  c.state.traffic = { [c.state.delivery.releases[1].revision]: 100 };
  assert.equal(
    v().sections.find((s) => s.title === "Active and history").rows[0].details
      .traffic,
    "Not serving",
  );
});
test("invalid inputs cannot bypass the workflow", () => {
  const { c, run } = setup();
  assert.throws(() =>
    run("create-preview", { pr: "5", hostname: "invalid", rule: "default" }),
  );
  assert.throws(() =>
    run("configure-preview", {
      branch: "feature",
      wildcard: "yes",
      autoDelete: true,
    }),
  );
  c.state.source = { mode: "Static", output: "missing", root: "." };
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.delivery.releases[0].status, "Failed");
});
test("preview updates and close affect only selected pull request", () => {
  const { c, run } = setup();
  run("create-preview", { pr: "42", hostname: "ready", rule: "default" });
  run("create-preview", { pr: "43", hostname: "pending", rule: "default" });
  run("update-preview", { pr: "42" });
  assert.equal(c.state.delivery.previews[0].pushes, 1);
  run("close-preview", { pr: "42" });
  assert.equal(c.state.delivery.previews[0].pr, "43");
});
test("rollback refuses running releases and incompatible destinations", () => {
  const { run } = setup();
  assert.throws(() =>
    run("rollback-traffic", { revision: "missing", compatible: true }),
  );
  run("start-deployment", { commit: "main", outcome: "queued" });
  assert.throws(
    () => run("rollback-traffic", { revision: "missing", compatible: true }),
    /progress/,
  );
});
test("queued deployments reconcile to a confirmed result", () => {
  const { c, run } = setup();
  run("start-deployment", { commit: "main", outcome: "queued" });
  const r = c.state.delivery.releases[0];
  run("reconcile-deployment", { revision: r.revision, outcome: "success" });
  assert.equal(r.status, "Deployed");
  assert.equal(c.state.traffic[r.revision], 100);
  assert.throws(() =>
    run("reconcile-deployment", { revision: r.revision, outcome: "success" }),
  );
});

test("promotion transfers a verified digest only through an authorized target", () => {
  const db = world();
  const source = context(db, "admin", "nd-dev");
  const target = context(db, "admin", "nd-prod");
  const act = (ctx, id, values) =>
    views(ctx)[0]
      .actions.find((a) => a.id === id)
      .run(values);
  const image = source.scope.revision;
  act(source, "promote-image", { revision: image, target: "nd-prod" });
  act(target, "accept-promotion", { source: "nd-dev" });
  assert.equal(
    target.state.delivery.releases[0].image,
    source.state.delivery.releases[0].image,
  );
  assert.equal(target.state.traffic[target.scope.revision], 100);
  assert.throws(() => act(target, "accept-promotion", { source: "ac-dev" }));
});
test("repository dependency warning follows pushes and feature settings", () => {
  const { c, run, v } = setup();
  run("set-dependency", { feature: true, version: "outdated" });
  assert.match(JSON.stringify(v().sections), /outdated/);
  run("set-dependency", { feature: true, version: "satisfied" });
  assert.doesNotMatch(JSON.stringify(v().sections), /outdated/);
  run("set-dependency", { feature: false, version: "missing" });
  assert.match(JSON.stringify(v().sections), /disabled/i);
});
test("cutover progresses in order without altering source until explicitly routed", () => {
  const { c, run } = setup();
  run("plan-cutover", {
    target: "us-east1",
    database: true,
    dependencies: true,
    smoke: true,
  });
  assert.throws(() =>
    run("advance-cutover", { step: "route", outcome: "success" }),
  );
  run("advance-cutover", { step: "provision", outcome: "success" });
  run("advance-cutover", { step: "migrate", outcome: "success" });
  run("advance-cutover", { step: "smoke", outcome: "success" });
  run("advance-cutover", { step: "route", outcome: "success" });
  assert.equal(c.state.delivery.cutover.status, "Traffic moved");
  assert.equal(c.scope.region, "us-west1");
  run("advance-cutover", { step: "cleanup", outcome: "success" });
  assert.equal(c.state.delivery.cutover.status, "Cleanup scheduled");
});
test("in-flight deploy applies its captured draft while later edits remain pending", () => {
  const { c, run } = setup();
  run("configure-build", {
    branch: "main",
    root: "apps/one",
    output: "dist",
    packages: "none",
    automatic: false,
  });
  run("start-deployment", { commit: "main", outcome: "queued" });
  const rev = c.state.delivery.releases[0].revision;
  run("configure-build", {
    branch: "main",
    root: "apps/two",
    output: "dist",
    packages: "none",
    automatic: false,
  });
  run("reconcile-deployment", { revision: rev, outcome: "success" });
  assert.equal(c.state.delivery.appliedConfig.root, "apps/one");
  assert.equal(c.state.delivery.config.root, "apps/two");
  assert.equal(c.state.pending.length, 1);
});
test("preview rules isolate resource choices and preserve old hostname settings", () => {
  const { c, run } = setup();
  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: true,
  });
  run("create-preview", { pr: "41", hostname: "ready", rule: "default" });
  run("create-preview-rule", {
    name: "experiments",
    branch: "test",
    database: "shared",
    wildcard: false,
    autoDelete: false,
    compute: "scale-to-zero",
    sockets: "none",
    email: "disabled",
    cache: "new",
    storage: "none",
    secret: "none",
    monitoring: "inherit",
  });
  run("create-preview", { pr: "42", hostname: "pending", rule: "experiments" });
  assert.equal(c.state.delivery.previews[0].wildcard, true);
  assert.equal(c.state.delivery.previews[1].wildcard, false);
  assert.equal(c.state.delivery.previews[1].database, "shared");
  run("configure-preview", {
    branch: "feature",
    wildcard: false,
    autoDelete: true,
  });
  assert.equal(c.state.delivery.previews[0].wildcard, true);
  run("close-preview", { pr: "42" });
  assert.equal(c.state.delivery.previews.length, 2);
});
test("release phase details distinguish warnings, failed builds, and traffic", () => {
  const { c, run, v } = setup();
  v();
  let first = c.state.delivery.releases[0];
  let detail = run("inspect-release", { revision: first.revision });
  assert.match(JSON.stringify(detail.sections), /Finished with warnings/);
  assert.match(JSON.stringify(detail.sections), /Routing traffic/);
  let failed = c.state.delivery.releases[2];
  detail = run("inspect-release", { revision: failed.revision });
  assert.match(JSON.stringify(detail.sections), /Failed/);
  assert.match(JSON.stringify(detail.sections), /Not serving/);
});
test("source identity failure and missing static directory create failed releases without traffic changes", () => {
  const { c, v, run } = setup();
  v();
  const serving = c.scope.revision;
  run("set-source-access", { available: false });
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.delivery.releases[0].status, "Failed");
  assert.match(c.state.delivery.releases[0].reason, /token/i);
  assert.equal(c.scope.revision, serving);
  run("set-source-access", { available: true });
  c.state.source = { mode: "Static", output: "missing", root: "." };
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.delivery.releases[0].status, "Failed");
  assert.match(c.state.delivery.releases[0].reason, /output/i);
  assert.equal(c.scope.revision, serving);
});
test("rollback comparison shows secret binding modes and never reveals values", () => {
  const { c, v, run } = setup();
  v();
  const rev = c.state.delivery.releases[1].revision;
  const r = run("compare-rollback", { revision: rev });
  assert.match(JSON.stringify(r), /environment variable/i);
  assert.match(JSON.stringify(r), /mounted/i);
  assert.match(JSON.stringify(r), /database/i);
});
test("required pipeline failure blocks routing and successful pipeline applies staged settings", () => {
  const { c, run } = setup();
  run("configure-pipeline", {
    build: "standard",
    migration: "required",
    post: "health-check",
  });
  run("set-pipeline-result", { migration: "failed" });
  let old = c.scope.revision;
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.scope.revision, old);
  assert.equal(c.state.delivery.releases[0].status, "Failed");
  assert.match(c.state.delivery.releases[0].reason, /migration/i);
  run("set-pipeline-result", { migration: "passed" });
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.notEqual(c.scope.revision, old);
});
test("preview hostname verification separates base, tenant and deeper host outcomes", () => {
  const { c, run } = setup();
  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: true,
  });
  run("create-preview", { pr: "55", hostname: "pending", rule: "default" });
  assert.throws(
    () =>
      run("verify-preview-host", {
        pr: "55",
        host: "tenant",
        outcome: "ready",
      }),
    /pending/i,
  );
  run("set-preview-host", { pr: "55", outcome: "ready" });
  run("verify-preview-host", { pr: "55", host: "tenant", outcome: "ready" });
  assert.equal(c.state.delivery.previews[0].tenant, "HTTPS verified");
  run("verify-preview-host", { pr: "55", host: "deeper", outcome: "ready" });
  assert.equal(c.state.delivery.previews[0].review, "Escalate deeper hostname");
});
test("redeploy records original commit and lineage while reusing the artifact", () => {
  const { c, v, run } = setup();
  v();
  const original = c.state.delivery.releases[1];
  run("redeploy", { revision: original.revision });
  const next = c.state.delivery.releases[0];
  assert.equal(next.origin, original.revision);
  assert.equal(next.commit, original.commit);
  assert.equal(next.image, original.image);
  assert.equal(next.build, "Skipped (reused artifact)");
});
test("working-directory recovery refreshes only the affected synthetic store", () => {
  const { c, v, run } = setup();
  v();
  assert.equal(
    c.state.delivery.storedPaths.cache,
    "/var/www/html/storage/cache.php",
  );
  run("recover-path", { store: "cache" });
  assert.equal(
    c.state.delivery.storedPaths.cache,
    "/workspace/storage/cache.php",
  );
  assert.equal(
    c.state.delivery.storedPaths.uploads,
    "/var/www/html/storage/uploads",
  );
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(
    c.state.delivery.releases[0].pathCheck,
    "Resolved refreshed cache path",
  );
});
test("reviews show exact traffic impact and staged versus applied settings", () => {
  const { c, v, run } = setup();
  run("configure-build", {
    branch: "main",
    root: "apps/new",
    output: "dist",
    packages: "none",
    automatic: false,
  });
  const deploy = v()
    .actions.find((x) => x.id === "start-deployment")
    .preview({ commit: "main", outcome: "success" });
  assert.match(JSON.stringify(deploy), /apps\/new/);
  assert.match(JSON.stringify(deploy), /migration/i);
  const rollback = v()
    .actions.find((x) => x.id === "rollback-traffic")
    .preview({
      revision: c.state.delivery.releases[1].revision,
      compatible: true,
    });
  assert.match(JSON.stringify(rollback), /Current traffic/);
  assert.match(JSON.stringify(rollback), /Proposed traffic/);
});
test("runtime packages are staged with static build-only availability", () => {
  const { c, v, run } = setup();
  c.state.source = {
    mode: "Static",
    root: ".",
    output: "dist",
    runtime: "Static",
  };
  run("configure-build", {
    branch: "main",
    root: ".",
    output: "dist",
    packages: "image-tools",
    automatic: false,
  });
  assert.match(JSON.stringify(v().sections), /build.only/i);
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.delivery.releases[0].packageAvailability, "Build only");
});
test("on-demand previews require an eligible open pull request", () => {
  const { run } = setup();
  assert.throws(
    () =>
      run("create-preview", { pr: "999", hostname: "ready", rule: "default" }),
    /open pull request/i,
  );
  run("create-preview", { pr: "42", hostname: "ready", rule: "default" });
  run("close-preview", { pr: "42" });
  assert.throws(
    () =>
      run("create-preview", { pr: "42", hostname: "ready", rule: "default" }),
    /open pull request/i,
  );
});
test("cutover failure leaves the source serving and can be retried", () => {
  const { c, run } = setup();
  run("plan-cutover", {
    target: "us-east1",
    database: true,
    dependencies: true,
    smoke: true,
  });
  const current = c.scope.revision;
  run("advance-cutover", { step: "provision", outcome: "failed" });
  assert.equal(c.state.delivery.cutover.status, "Ready for review");
  assert.equal(c.scope.revision, current);
  run("advance-cutover", { step: "provision", outcome: "success" });
  assert.equal(c.state.delivery.cutover.status, "Provisioned");
  assert.match(c.state.delivery.cutover.destination, /us-east1/);
});
test("push trigger uses configured branch and never bypasses disabled automation", () => {
  const { c, run } = setup();
  assert.throws(() => run("push-deployment", { branch: "main" }), /disabled/i);
  run("configure-build", {
    branch: "main",
    root: ".",
    output: "",
    packages: "none",
    automatic: true,
  });
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.throws(() => run("push-deployment", { branch: "other" }), /branch/i);
  run("push-deployment", { branch: "main" });
  assert.equal(c.state.delivery.releases[0].trigger, "Push");
});
test("preview rule snapshots inherited resources and explicitly linked references", () => {
  const { c, run } = setup();
  run("create-preview-rule", {
    name: "qa",
    branch: "test",
    database: "new",
    wildcard: true,
    autoDelete: true,
    cache: "shared",
    storage: "none",
    secret: "service-token-ref",
    monitoring: "inherit",
    compute: "scale-to-zero",
    sockets: "none",
    email: "disabled",
  });
  run("create-preview", { pr: "41", rule: "qa", hostname: "ready" });
  const p = c.state.delivery.previews[0];
  assert.equal(p.cache, "shared");
  assert.equal(p.storage, "none");
  assert.equal(p.secret, "service-token-ref");
  assert.equal(p.monitoring, "inherit");
  assert.equal(JSON.stringify(p).includes("secret-value"), false);
});
test("cancellation permission is distinct from deployment permission", () => {
  const { v } = setup();
  assert.deepEqual(v().actions.find((a) => a.id === "start-deployment").roles, [
    "admin",
    "operator",
  ]);
  assert.deepEqual(
    v().actions.find((a) => a.id === "cancel-deployment").roles,
    ["admin"],
  );
});
test("never-deployed environment starts empty and first publish sets Running", () => {
  const c = sample();
  c.scope.status = "Ready";
  c.scope.deployed = "";
  c.scope.revision = "Not deployed";
  c.state.traffic = {};
  const view = () => views(c)[0];
  assert.equal(
    view().sections.find((s) => s.title === "Active and history").rows.length,
    0,
  );
  assert.ok(view().actions.find((a) => a.id === "rollback-traffic").disabled);
  view()
    .actions.find((a) => a.id === "start-deployment")
    .run({ commit: "main", outcome: "success" });
  assert.equal(c.scope.status, "Running");
  assert.notEqual(c.scope.revision, "Not deployed");
  assert.ok(c.scope.deployed);
});
test("unknown deployment stays visible until reconciliation without changing traffic", () => {
  const { c, run } = setup();
  const old = c.scope.revision;
  const outcome = run("start-deployment", {
    commit: "main",
    outcome: "unknown",
  });
  assert.equal(outcome.status, "pending");
  const r = c.state.delivery.releases[0];
  assert.equal(r.status, "Unknown");
  assert.equal(c.scope.revision, old);
  assert.throws(() =>
    run("start-deployment", { commit: "main", outcome: "success" }),
  );
  run("reconcile-deployment", { revision: r.revision, outcome: "failed" });
  assert.equal(r.status, "Failed");
  assert.equal(c.scope.revision, old);
});
test("cancellation closes once deployment phase begins and serving traffic remains live", () => {
  const { c, run } = setup();
  const old = c.scope.revision;
  run("start-deployment", { commit: "main", outcome: "queued" });
  let r = c.state.delivery.releases[0];
  run("advance-deployment", { revision: r.revision, phase: "building" });
  assert.equal(r.status, "Building");
  run("advance-deployment", { revision: r.revision, phase: "deploying" });
  assert.equal(r.status, "Deploying");
  assert.throws(() => run("cancel-deployment", {}), /No deployment/);
  assert.equal(c.scope.revision, old);
  run("reconcile-deployment", { revision: r.revision, outcome: "success" });
  assert.equal(c.scope.revision, r.revision);
});
test("source review detects known manifests and static defaults without changing selected mode", () => {
  const c = sample();
  c.state.source = {
    repository: "notarydash/portal",
    branch: "main",
    root: "apps/web",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
  };
  let src = views(c)[0].sections.find((s) => s.title === "Source and build");
  assert.match(JSON.stringify(src), /apps\/admin/);
  assert.match(JSON.stringify(src), /dist/);
  const other = sample();
  other.state.source = {
    repository: "examples/plain-html",
    branch: "main",
    root: "",
    runtime: "HTML",
    mode: "Static",
    output: "",
  };
  src = views(other)[0].sections.find((s) => s.title === "Source and build");
  assert.match(JSON.stringify(src), /Application root/);
  assert.match(JSON.stringify(src), /Static only/);
});
test("build paths must remain relative to repository", () => {
  const { run } = setup();
  assert.throws(() =>
    run("configure-build", {
      branch: "main",
      root: "/etc",
      output: "dist",
      packages: "none",
      automatic: false,
    }),
  );
  assert.throws(() =>
    run("configure-build", {
      branch: "main",
      root: ".",
      output: "/tmp",
      packages: "none",
      automatic: false,
    }),
  );
});
test("empty application root and static output denote the repository root", () => {
  const { c, run } = setup();
  run("configure-build", {
    branch: "main",
    root: "",
    output: "",
    packages: "none",
    automatic: false,
  });
  assert.equal(c.state.delivery.config.root, "");
  assert.equal(c.state.delivery.config.output, "");
});
test("release captures pipeline before subsequent edits", () => {
  const { c, run } = setup();
  run("configure-pipeline", {
    build: "standard",
    migration: "required",
    post: "health-check",
  });
  run("start-deployment", { commit: "main", outcome: "queued" });
  const rev = c.state.delivery.releases[0].revision;
  run("configure-pipeline", {
    build: "static",
    migration: "none",
    post: "none",
  });
  run("reconcile-deployment", { revision: rev, outcome: "success" });
  assert.equal(c.state.delivery.appliedPipeline.migration, "required");
  assert.equal(c.state.delivery.pipeline.migration, "none");
  assert.equal(c.state.pending.length, 1);
});

test("delivery projects webhook ownership without mutating integration state", () => {
  const c = sample();
  c.state.integrations = {
    deployWebhook: {
      endpointId: "release-relay",
      events: ["Deployment succeeded", "Deployment failed"],
    },
  };
  const before = JSON.stringify(c.state.integrations);
  const v = views(c)[0];
  const section = v.sections.find((s) => s.title === "Deployment events");
  assert.match(JSON.stringify(section), /release-relay/);
  assert.match(JSON.stringify(section), /Deployment succeeded/);
  assert.equal(JSON.stringify(c.state.integrations), before);
  assert.ok(v.links.some((l) => l.view === "deployment-webhooks"));
});
test("preview replication preserves compute, sockets and email choices", () => {
  const { c, run } = setup();
  run("create-preview-rule", {
    name: "preview",
    branch: "feature",
    database: "none",
    wildcard: false,
    autoDelete: true,
    compute: "scale-to-zero",
    sockets: "shared",
    email: "sink",
    cache: "new",
    storage: "none",
    secret: "none",
    monitoring: "inherit",
  });
  run("create-preview", { pr: "41", rule: "preview", hostname: "ready" });
  const p = c.state.delivery.previews[0];
  assert.equal(p.compute, "scale-to-zero");
  assert.equal(p.sockets, "shared");
  assert.equal(p.email, "sink");
});
test("ineligible package cannot be staged and leaves current configuration intact", () => {
  const { c, run } = setup();
  run("set-package-eligibility", { eligible: false });
  assert.throws(
    () =>
      run("configure-build", {
        branch: "main",
        root: ".",
        output: "",
        packages: "image-tools",
        automatic: false,
      }),
    /eligible/i,
  );
  assert.equal(c.state.delivery.config.packages, "none");
});
test("release inspection can narrow to the build step or show all steps", () => {
  const { c, v, run } = setup();
  v();
  const rev = c.state.delivery.releases[0].revision;
  const one = run("inspect-release", { revision: rev, phase: "build" });
  assert.equal(one.sections[0].rows.length, 1);
  assert.equal(one.sections[0].rows[0].id, "build");
  const all = run("inspect-release", { revision: rev, phase: "all" });
  assert.ok(all.sections[0].rows.length > 1);
});
test("stopped environments cannot start preview builds or path recovery", () => {
  const { c, run } = setup();
  run("create-preview", { pr: "42", rule: "default", hostname: "ready" });
  c.scope.status = "Stopped";
  assert.throws(() => run("update-preview", { pr: "42" }), /stopped/i);
  assert.throws(
    () =>
      run("create-preview", { pr: "43", rule: "default", hostname: "ready" }),
    /stopped/i,
  );
  assert.throws(() => run("recover-path", { store: "cache" }), /stopped/i);
});
test("commit and release evidence expose copyable redacted output", () => {
  const { c, v, run } = setup();
  v();
  const r = c.state.delivery.releases[0];
  const commit = run("inspect-commit", { revision: r.revision });
  assert.match(commit.detail, new RegExp(r.commit));
  const evidence = run("inspect-release", {
    revision: r.revision,
    phase: "all",
  });
  assert.ok(evidence.copy.some((x) => x.text === r.revision));
  assert.ok(evidence.copy.some((x) => x.label.includes("logs")));
});
test("rollback and deploy reviews expose structured change values", () => {
  const { c, v } = setup();
  v();
  const r = c.state.delivery.releases[1];
  const x = v()
    .actions.find((a) => a.id === "rollback-traffic")
    .preview({ revision: r.revision, compatible: true });
  assert.equal(typeof x.changes["Current traffic"], "object");
});

test("release details associate only webhook attempts for that revision", () => {
  const { c, v, run } = setup();
  v();
  const r = c.state.delivery.releases[0];
  c.state.integrations = {
    deployWebhook: {
      attempts: [
        {
          id: "attempt-1",
          revision: r.revision,
          event: "Deployment succeeded",
          status: "Acknowledged",
          receipt: "200",
        },
        {
          id: "other",
          revision: "other",
          event: "Deployment failed",
          status: "Unverified",
          receipt: "timeout",
        },
      ],
    },
  };
  const detail = run("inspect-release", {
    revision: r.revision,
    phase: "post",
  });
  assert.match(JSON.stringify(detail), /attempt-1/);
  assert.doesNotMatch(JSON.stringify(detail), /other/);
});

test("preview catalog options and visible counts follow sandbox creation and cleanup", () => {
  const lab = createLab();
  const identity = { role: "admin", scope: "nd-dev" };
  const url = (suffix = "") => new URL("http://test.invalid/api/lab" + suffix);
  const snapshot = () => lab("GET", url("?role=admin&scope=nd-dev"));
  const view = () => snapshot().views.find((v) => v.id === "deployments");
  const action = (id) => view().actions.find((a) => a.id === id);
  const previewActions = [
    "update-preview",
    "close-preview",
    "set-preview-host",
    "verify-preview-host",
  ];
  const options = (id) => {
    const field = action(id).fields.find((f) => f.key === "pr");
    assert.equal(field.kind, "select");
    return field.options.map((o) => o.value);
  };
  const assertCount = (count) => {
    const snap = snapshot();
    const records = view().sections.find(
      (s) => s.title === "Preview environments",
    );
    assert.equal(records.rows.length, count);
    assert.equal(snap.scope.previews, count);
    assert.equal(
      snap.scopes.find((s) => s.id === identity.scope).previews,
      count,
    );
  };
  function review(action, values) {
    return lab(
      "POST",
      url("/review"),
      { ...identity, action, values },
      String(snapshot().version),
    );
  }
  function run(action, values) {
    const draft = review(action, values);
    return lab(
      "POST",
      url("/apply"),
      { ...identity, id: draft.id },
      String(snapshot().version),
    );
  }

  assertCount(0);
  for (const id of previewActions) {
    assert.match(action(id).disabled, /no preview environments/i);
    assert.deepEqual(options(id), []);
    assert.throws(() => review(id, {}), { code: 409 });
  }
  run("create-preview", { pr: "41", hostname: "pending", rule: "default" });
  assertCount(1);
  assert.match(action("set-preview-host").disabled, /wildcard HTTPS/i);
  assert.deepEqual(options("verify-preview-host"), ["41"]);
  assert.match(
    action("verify-preview-host").description,
    /require a ready wildcard/i,
  );
  assert.deepEqual(options("update-preview"), ["41"]);
  assert.throws(() => review("update-preview", { pr: "42" }), /pull request/i);

  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: false,
  });
  run("create-preview", { pr: "55", hostname: "pending", rule: "default" });
  assertCount(2);
  assert.deepEqual(options("set-preview-host"), ["55"]);
  assert.deepEqual(options("verify-preview-host"), ["41", "55"]);

  run("close-preview", { pr: "55" });
  assertCount(2);
  assert.deepEqual(options("update-preview"), ["41"]);
  assert.deepEqual(options("close-preview"), ["41"]);
  assert.deepEqual(options("verify-preview-host"), ["41", "55"]);
  for (const id of ["update-preview", "close-preview"]) {
    assert.throws(() => review(id, { pr: "55" }), /pull request/i);
  }

  run("close-preview", { pr: "41" });
  assertCount(1);
  assert.match(
    action("update-preview").disabled,
    /no previews have an open pull request/i,
  );
  assert.match(
    action("close-preview").disabled,
    /no previews have an open pull request/i,
  );
  assert.deepEqual(options("set-preview-host"), ["55"]);
});

test("a retained preview's closed pull request rejects direct push and closure attempts", () => {
  const { c, run } = setup();
  run("configure-preview", {
    branch: "feature",
    wildcard: true,
    autoDelete: false,
  });
  run("create-preview", { pr: "55", hostname: "pending", rule: "default" });
  run("close-preview", { pr: "55" });
  for (const id of ["update-preview", "close-preview"]) {
    assert.throws(() => run(id, { pr: "55" }), {
      code: 409,
      message: "Pull request is closed.",
    });
  }
  assert.equal(c.state.delivery.previews.length, 1);
  assert.equal(c.state.delivery.previews[0].pushes, undefined);
});

test("promotion uses reviewed artifact without target source access and checks actual serving traffic", () => {
  const db = world();
  const source = context(db, "admin", "nd-dev");
  const target = context(db, "admin", "nd-prod");
  const run = (c, id, values = {}) =>
    views(c)[0]
      .actions.find((a) => a.id === id)
      .run(values);
  run(source, "promote-image", {
    revision: source.scope.revision,
    target: "nd-prod",
  });
  run(target, "set-source-access", { available: false });
  run(target, "accept-promotion", { source: "nd-dev" });
  const r = target.state.delivery.releases[0];
  assert.equal(r.image, source.state.delivery.releases[0].image);
  assert.equal(r.status, "Deployed");
  target.scope.status = "Stopped";
  assert.throws(
    () =>
      run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" }),
    /not currently serving/,
  );
  assert.match(
    run(target, "inspect-release", { revision: r.revision }).detail,
    /traffic 0%/,
  );
  target.scope.status = "Running";
  target.state.traffic = { other: 100 };
  assert.throws(
    () =>
      run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" }),
    /not currently serving/,
  );
  target.state.traffic = { [r.revision]: 100 };
  run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" });
  assert.match(JSON.stringify(views(source)[0].sections), /Verified/);
});

test("promotion preserves canceled, unknown and post-deploy failure evidence", () => {
  for (const outcome of [
    "queued",
    "unknown",
    "post-failure",
    "failed",
  ]) {
    const db = world();
    const source = context(db, "admin", "nd-dev");
    const target = context(db, "admin", "nd-prod");
    const run = (c, id, values = {}) =>
      views(c)[0]
        .actions.find((a) => a.id === id)
        .run(values);
    run(source, "promote-image", {
      revision: source.scope.revision,
      target: "nd-prod",
    });
    const { status } = run(target, "accept-promotion", {
      source: "nd-dev",
      outcome,
    });
    const expected = {
      failed: "failed",
      "post-failure": "partial",
      queued: "pending",
      unknown: "pending",
    };
    assert.equal(status, expected[outcome]);
    const r = target.state.delivery.releases[0];
    const checkPhases = () => {
      const phases = run(target, "inspect-release", { revision: r.revision })
        .sections[0].rows;
      for (const id of ["build", "push"])
        assert.match(
          phases.find((x) => x.id === id).cells.Status,
          /Skipped.*reused artifact/,
        );
    };
    checkPhases();
    assert.throws(() =>
      run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" }),
    );
    if (outcome === "queued") {
      run(target, "advance-deployment", {
        revision: r.revision,
        phase: "building",
      });
      assert.equal(r.status, "Preparing");
      checkPhases();
      const detail = run(target, "inspect-release", { revision: r.revision });
      const phases = detail.sections[0].rows;
      assert.equal(
        phases.find((x) => x.id === "deploy").cells.Status,
        "Not started",
      );
      run(target, "cancel-deployment");
      assert.equal(source.org.delivery.promotions[0].status, "Canceled");
      checkPhases();
    }
    if (outcome === "unknown") {
      run(target, "reconcile-deployment", {
        revision: r.revision,
        outcome: "success",
      });
      run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" });
      checkPhases();
    }
    if (outcome === "failed")
      assert.match(r.reason, /target deployment failed/i);
    assert.match(JSON.stringify(views(target)[0].sections), /promotion/i);
  }
});

test("superseded handoffs stay visible and smoke checks follow the newest serving revision", () => {
  const db = world();
  const source = context(db, "admin", "nd-dev");
  const target = context(db, "admin", "nd-prod");
  const run = (c, id, values = {}) =>
    views(c)[0]
      .actions.find((a) => a.id === id)
      .run(values);
  const revision = source.scope.revision;
  run(source, "promote-image", { revision, target: "nd-prod" });
  run(source, "promote-image", { revision, target: "nd-prod" });
  assert.equal(source.org.delivery.promotions[0].status, "Superseded");
  run(target, "accept-promotion", { source: "nd-dev" });
  run(target, "start-deployment", { commit: "main", outcome: "success" });
  assert.throws(
    () =>
      run(target, "promotion-smoke", { source: "nd-dev", outcome: "passed" }),
    /not currently serving/,
  );
  assert.match(JSON.stringify(views(source)[0].sections), /Superseded/);
});

test("promotion phase evidence follows queued, preparing, deploying, failure and unknown states", () => {
  for (const outcome of [
    "queued",
    "unknown",
    "failed",
    "success",
    "post-failure",
  ]) {
    const db = world();
    const source = context(db, "admin", "nd-dev");
    const target = context(db, "admin", "nd-prod");
    const run = (c, id, values = {}) =>
      views(c)[0]
        .actions.find((a) => a.id === id)
        .run(values);
    run(source, "promote-image", {
      revision: source.scope.revision,
      target: "nd-prod",
    });
    run(target, "accept-promotion", { source: "nd-dev", outcome });
    const r = target.state.delivery.releases[0];
    const phase = () =>
      Object.fromEntries(
        run(target, "inspect-release", {
          revision: r.revision,
        }).sections[0].rows.map((x) => [x.id, x.cells.Status]),
      );
    let expected =
      outcome === "queued"
        ? ["Not started", "Not started", "Not started"]
        : outcome === "unknown"
          ? ["Unknown", "Unknown", "Unknown"]
          : outcome === "failed"
            ? ["Finished", "Failed", "Not started"]
            : [
                "Finished",
                "Finished",
                outcome === "post-failure" ? "Failed" : "Succeeded",
              ];
    let p = phase();
    assert.deepEqual([p.provision, p.deploy, p.post], expected);
    assert.match(p.build, /Skipped/);
    assert.match(p.push, /Skipped/);
    if (outcome === "queued") {
      run(target, "advance-deployment", {
        revision: r.revision,
        phase: "building",
      });
      p = phase();
      assert.equal(p.provision, "Finished");
      assert.equal(p.deploy, "Not started");
      run(target, "advance-deployment", {
        revision: r.revision,
        phase: "deploying",
      });
      p = phase();
      assert.equal(p.deploy, "Running");
      assert.equal(p.post, "Not started");
      run(target, "reconcile-deployment", {
        revision: r.revision,
        outcome: "failed",
      });
      assert.equal(phase().deploy, "Unknown");
    }
  }
});

test("failed reconciliation retains observed milestones without inventing a failure phase", () => {
  for (const initial of ["queued", "unknown", "preparing", "deploying"]) {
    const db = world();
    const source = context(db, "admin", "nd-dev");
    const target = context(db, "admin", "nd-prod");
    const run = (c, id, values = {}) =>
      views(c)[0]
        .actions.find((a) => a.id === id)
        .run(values);
    run(source, "promote-image", {
      revision: source.scope.revision,
      target: "nd-prod",
    });
    run(target, "accept-promotion", {
      source: "nd-dev",
      outcome: initial === "unknown" ? "unknown" : "queued",
    });
    const r = target.state.delivery.releases[0];
    if (["preparing", "deploying"].includes(initial))
      run(target, "advance-deployment", {
        revision: r.revision,
        phase: "building",
      });
    if (initial === "deploying")
      run(target, "advance-deployment", {
        revision: r.revision,
        phase: "deploying",
      });
    run(target, "reconcile-deployment", {
      revision: r.revision,
      outcome: "failed",
    });
    const phases = Object.fromEntries(
      run(target, "inspect-release", {
        revision: r.revision,
      }).sections[0].rows.map((x) => [x.id, x.cells.Status]),
    );
    assert.equal(
      phases.provision,
      ["preparing", "deploying"].includes(initial) ? "Finished" : "Unknown",
    );
    assert.equal(phases.deploy, "Unknown");
    assert.equal(phases.post, "Unknown");
    assert.match(phases.build, /Skipped/);
    assert.match(phases.push, /Skipped/);
    assert.match(r.reason, /phase unknown/);
  }
});

test("ordinary failed reconciliation also preserves only observed phase evidence", () => {
  for (const initial of ["queued", "unknown", "building", "deploying"]) {
    const { c, run } = setup();
    run("start-deployment", {
      commit: "main",
      outcome: initial === "unknown" ? "unknown" : "queued",
    });
    const r = c.state.delivery.releases[0];
    if (["building", "deploying"].includes(initial))
      run("advance-deployment", { revision: r.revision, phase: "building" });
    if (initial === "deploying")
      run("advance-deployment", { revision: r.revision, phase: "deploying" });
    run("reconcile-deployment", { revision: r.revision, outcome: "failed" });
    const p = Object.fromEntries(
      run("inspect-release", { revision: r.revision }).sections[0].rows.map(
        (x) => [x.id, x.cells.Status],
      ),
    );
    assert.equal(
      p.provision,
      ["building", "deploying"].includes(initial) ? "Finished" : "Unknown",
    );
    assert.equal(p.build, initial === "deploying" ? "Finished" : "Unknown");
    assert.equal(p.push, initial === "deploying" ? "Finished" : "Unknown");
    assert.equal(p.deploy, "Unknown");
    assert.equal(p.post, "Unknown");
  }
});

test("reviews bind immutable artifacts and reject blocked or stale deployments", () => {
  const { c, v, run } = setup();
  const deploy = v().actions.find((a) => a.id === "start-deployment");
  const preview = deploy.preview({ commit: "main", outcome: "success" });
  assert.match(preview.changes.Image, /^sha256:[a-f0-9]{64}$/);
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(c.state.delivery.releases[0].commit, preview.changes.Commit);
  assert.equal(c.state.delivery.releases[0].image, preview.changes.Image);
  assert.throws(
    () =>
      v()
        .actions.find((a) => a.id === "redeploy")
        .preview({
          revision: c.state.delivery.releases.find((r) => r.status === "Failed")
            .revision,
        }),
    /artifact/i,
  );
  c.scope.status = "Stopped";
  assert.throws(
    () => deploy.preview({ commit: "main", outcome: "success" }),
    /stopped/i,
  );

  const lab = createLab();
  const url = (suffix = "") => new URL("http://test.invalid/api/lab" + suffix);
  const id = { role: "admin", scope: "nd-dev" };
  const version = () =>
    String(lab("GET", url("?role=admin&scope=nd-dev")).version);
  const draft = lab(
    "POST",
    url("/review"),
    {
      ...id,
      action: "start-deployment",
      values: { commit: "main", outcome: "success" },
    },
    version(),
  );
  const other = lab(
    "POST",
    url("/review"),
    {
      ...id,
      action: "start-deployment",
      values: { commit: "previous", outcome: "success" },
    },
    version(),
  );
  lab("POST", url("/apply"), { ...id, id: other.id }, version());
  assert.throws(
    () => lab("POST", url("/apply"), { ...id, id: draft.id }, version()),
    /review/i,
  );
});

test("non-main pushes retain their source branch and redeploy retains artifact history", () => {
  const { c, v, run } = setup();
  run("configure-build", {
    branch: "feature",
    root: ".",
    output: "",
    packages: "none",
    automatic: true,
  });
  run("start-deployment", { commit: "main", outcome: "success" });
  const preview = v()
    .actions.find((a) => a.id === "push-deployment")
    .preview({ branch: "feature" });
  run("push-deployment", { branch: "feature" });
  const origin = c.state.delivery.releases[0];
  assert.equal(origin.branch, "feature");
  assert.equal(origin.commit, preview.changes.Commit);
  assert.equal(origin.image, preview.changes.Image);
  assert.notEqual(origin.commit, "a12bc34");
  const review = v()
    .actions.find((a) => a.id === "redeploy")
    .preview({ revision: origin.revision });
  assert.equal(review.changes.Image, origin.image);
  run("redeploy", { revision: origin.revision });
  const next = c.state.delivery.releases[0];
  assert.equal(next.image, origin.image);
  assert.equal(next.origin, origin.revision);
  const detail = run("inspect-release", { revision: next.revision });
  assert.ok(
    detail.links.some((link) => link.values?.revision === origin.revision),
  );
});

test("scoped staged reviews preserve edits through cancellation and failed release", () => {
  const lab = createLab();
  const url = (suffix = "") => new URL("http://test.invalid/api/lab" + suffix);
  const role = "admin";
  const scope = "nd-dev";
  const snapshot = (who = role, where = scope) =>
    lab("GET", url("?role=" + who + "&scope=" + where));
  const review = (action, values) =>
    lab(
      "POST",
      url("/review"),
      { role, scope, action, values },
      String(snapshot().version),
    );
  const apply = (draft) =>
    lab(
      "POST",
      url("/apply"),
      { role, scope, id: draft.id },
      String(snapshot().version),
    );
  const configure = (root) =>
    apply(
      review("configure-build", {
        branch: "main",
        root,
        output: "",
        packages: "none",
        automatic: false,
      }),
    );
  configure("apps/one");
  configure("apps/two");
  const staged = snapshot().stagedDeployment;
  assert.equal(staged.count, 1);
  assert.equal(staged.deployAction.id, "start-deployment");
  assert.equal(snapshot("viewer").stagedDeployment, undefined);
  assert.equal(snapshot(role, "nd-prod").stagedDeployment, undefined);
  const reviewOnly = review(staged.reviewAction.id, {});
  assert.equal(reviewOnly.target, snapshot().scope.resource);
  assert.equal(reviewOnly.changes["Staged changes"][0].Before.root, ".");
  assert.equal(reviewOnly.changes["Staged changes"][0].After.root, "apps/two");
  assert.equal(snapshot().stagedDeployment.count, 1);
  apply(
    review(staged.deployAction.id, {
      commit: "main",
      outcome: "build-failure",
    }),
  );
  assert.equal(snapshot().stagedDeployment.count, 1);
  apply(review(staged.deployAction.id, { commit: "main", outcome: "success" }));
  assert.equal(snapshot().stagedDeployment, undefined);
});

test("post-deploy failure retains the unresolved pipeline while clearing verified build settings", () => {
  const { c, run } = setup();
  run("configure-build", {
    branch: "main",
    root: "apps/web",
    output: "",
    packages: "none",
    automatic: false,
  });
  run("configure-pipeline", {
    build: "standard",
    migration: "none",
    post: "health-check",
  });
  const outcome = run("start-deployment", {
    commit: "main",
    outcome: "post-failure",
  });
  assert.equal(outcome.status, "partial");
  const release = c.state.delivery.releases[0];
  assert.equal(release.post, "Failed");
  assert.equal(c.state.traffic[release.revision], 100);
  assert.equal(c.state.delivery.appliedPipeline.post, "health-check");
  assert.equal(c.state.delivery.appliedConfig.root, "apps/web");
  assert.equal(c.state.pending.length, 1);
  assert.match(c.state.pending[0], /Delivery pipeline configuration/);
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.deepEqual(c.state.pending, []);
  assert.equal(release.post, "Failed");
});

test("saved group redeploy reuses immutable images after a direct config change and leaves unrelated pending settings", () => {
  const { c, run } = setup();
  const actions = () => views(c).find(({ id }) => id === "redeploy-groups").actions;
  const groupAction = (id) => actions().find((item) => item.id === id);
  run("configure-build", {
    branch: "main",
    root: "apps/web",
    output: "",
    packages: "none",
    automatic: false,
  });
  runtimeViews(c);
  const before = c.scope.revision;
  const release = c.state.delivery.releases[0];
  c.state.traffic = { [before]: 70, [c.state.delivery.releases[1].revision]: 30 };
  groupAction("configure-redeploy-group").run({ target0: true, target1: true });
  const edit = { service: c.scope.resource, timeout: 420, eligible: true };
  groupAction("simulate-redeploy-service-edit").run(edit);
  const failed = { outcome: "unhealthy" };
  assert.equal(groupAction("redeploy-saved-group").run(failed).status, "partial");
  assert.equal(c.scope.revision, before);
  assert.equal(c.state.traffic[before], 70);
  const input = { outcome: "healthy" };
  const { changes } = groupAction("redeploy-saved-group").preview(input);
  assert.equal(changes.Targets[0]["Service configuration"]["Request timeout (seconds)"], 420);
  assert.equal(changes.Targets[0].Containers[0].image, release.image);
  assert.equal(changes.Targets[1].Containers.length, 2);
  assert.equal(groupAction("redeploy-saved-group").run(input).status, "verified");
  assert.equal(c.scope.revision, changes.Targets[0]["New revision"]);
  assert.equal(c.state.traffic[c.scope.revision], 70);
  assert.equal(c.state.traffic[c.state.delivery.releases.find((r) => r.revision.endsWith("-previous")).revision], 30);
  assert.match(c.state.pending[0], /Delivery build configuration/);
  assert.equal(c.state.delivery.releases[0].image, release.image);
  assert.equal(c.state.delivery.releases[0].webSnapshot.capacity.timeout, 420);
  groupAction("simulate-redeploy-service-edit").run({ ...edit, eligible: false });
  assert.throws(() => groupAction("redeploy-saved-group").preview(input), /identity or label changed/);
  assert.throws(() => groupAction("redeploy-saved-group").run(input), /identity or label changed/);
});

test("queued deployments retain captured web settings and rollback restores a verified snapshot", () => {
  const { c, v, run } = setup();
  const original = c.scope.revision;
  const web = () => runtimeViews(c).find(({ id }) => id === "runtime-web");
  const stage = (php, timeout) => {
    const action = web().actions.find(({ id }) => id === "runtime-web-settings");
    const values = Object.fromEntries(action.fields.map((field) => [field.key, field.value]));
    action.run({ ...values, php, timeout });
  };
  stage("8.3", 70);
  run("start-deployment", { commit: "main", outcome: "queued" });
  const capture = c.state.delivery.releases[0];
  stage("8.5", 90);
  assert.equal(web().facts["Runtime image"], "PHP 8.4");

  run("reconcile-deployment", { revision: capture.revision, outcome: "success" });
  assert.equal(web().facts["Runtime image"], "PHP 8.3");
  assert.equal(c.state.pending.length, 2);
  run("start-deployment", { commit: "main", outcome: "build-failure" });
  assert.equal(web().facts["Runtime image"], "PHP 8.3");
  assert.equal(c.state.pending.length, 2);
  run("start-deployment", { commit: "main", outcome: "success" });
  assert.equal(web().facts["Runtime image"], "PHP 8.5");
  assert.deepEqual(c.state.pending, []);
  stage("8.3", 75);

  const rollback = v().actions.find(({ id }) => id === "rollback-traffic");
  const beforeAndAfter = rollback.preview({ revision: original }).changes["Web configuration"];
  assert.equal(beforeAndAfter.Before.runtime.php, "8.5");
  assert.equal(beforeAndAfter.After.runtime.php, "8.4");
  assert.equal(
    rollback.preview({ revision: original + "-previous" }).changes["Web configuration"].After,
    "Historical runtime evidence unavailable",
  );
  run("rollback-traffic", { revision: original, compatible: true });
  assert.equal(web().facts["Runtime image"], "PHP 8.4");
  assert.equal(c.state.pending.length, 2);
});

test("redeploy group drafts are environment-bound and reject a label change before dispatch", () => {
  const lab = createLab();
  const url = (suffix = "") => new URL("http://example.invalid/api/lab" + suffix);
  const get = (role = "admin", scope = "nd-dev") =>
    lab("GET", url("?role=" + role + "&scope=" + scope));
  const post = (path, data) =>
    lab("POST", url("/" + path), { role: "admin", scope: "nd-dev", ...data }, String(get().version));
  const configure = post("review", {
    action: "configure-redeploy-group",
    values: { target0: true, target1: false },
  });
  post("apply", { id: configure.id });
  assert.equal(get("viewer").views.some((view) => view.id === "redeploy-groups"), false);
  const other = get("admin", "nd-prod").views.find((view) => view.id === "redeploy-groups");
  assert.equal(other.actions.find((a) => a.id === "redeploy-saved-group").disabled,
    "Choose labeled services in Redeploy groups.");
  const draft = post("review", { action: "redeploy-saved-group", values: { outcome: "healthy" } });
  assert.throws(() => post("apply", { scope: "nd-prod", id: draft.id }), { code: 403 });
  const edit = post("review", {
    action: "simulate-redeploy-service-edit",
    values: { service: get().scope.resource, timeout: 420, eligible: false },
  });
  post("apply", { id: edit.id });
  assert.throws(() => post("apply", { id: draft.id }), { code: 409 });
  assert.throws(() => post("review", {
    action: "redeploy-saved-group",
    values: { outcome: "healthy" },
  }), /identity or label changed/);
});

test("release inspection preserves cache and upload evidence across queued deployments and recovery", () => {
  const { c, v, run } = setup();
  v();
  const [current, previous, failed, canceled] = c.state.delivery.releases;
  const inspect = (revision) => run("inspect-release", { revision });
  const fields = (revision) => inspect(revision).facts;

  assert.equal(fields(previous.revision)["Working directory"], "/var/www/html");
  const before = fields(current.revision);
  assert.equal(before["Working directory"], "/workspace");
  assert.match(before["Compatibility"], /symlink/i);
  assert.match(fields(previous.revision)["Redacted trace comparison"], /unavailable/i);
  assert.match(before["Redacted trace comparison"], /\/var\/www\/html.*\/workspace/);
  assert.equal(before["Stored cache path"], "/var/www/html/storage/cache.php");
  assert.equal(before["Stored uploads path"], "/var/www/html/storage/uploads");
  for (const entry of [failed, canceled]) {
    assert.equal(fields(entry.revision)["Working directory"], "Evidence unavailable");
    assert.equal(fields(entry.revision)["Stored cache path"], undefined);
  }

  run("start-deployment", { commit: "main", outcome: "queued" });
  const queued = c.state.delivery.releases[0].revision;
  assert.equal(fields(queued)["Stored cache path"], undefined);
  run("recover-path", { store: "cache" });
  run("reconcile-deployment", { revision: queued, outcome: "success" });
  assert.equal(fields(queued)["Stored cache path"], before["Stored cache path"]);

  run("start-deployment", { commit: "main", outcome: "success" });
  const recovered = fields(c.scope.revision);
  assert.equal(recovered["Stored cache path"], "/workspace/storage/cache.php");
  assert.equal(recovered["Cache outcome"], "Resolved refreshed cache path");
  assert.equal(recovered["Stored uploads path"], before["Stored uploads path"]);
  assert.match(recovered["Uploads outcome"], /unchanged/i);
  assert.deepEqual(fields(current.revision), before);

  run("redeploy", { revision: previous.revision });
  const reused = fields(c.scope.revision);
  assert.equal(reused["Working directory"], "/var/www/html");
  assert.equal(reused["Stored cache path"], recovered["Stored cache path"]);
  assert.match(reused["Cache outcome"], /cannot resolve/i);
});

test("promoted and grouped releases retain the old image path with scoped store evidence", () => {
  const db = world();
  const source = context(db, "admin", "nd-dev");
  const target = context(db, "admin", "nd-prod");
  const invoke = (ctx, view, id, data) =>
    views(ctx)
      .find((item) => item.id === view)
      .actions.find((action) => action.id === id)
      .run(data);
  const deploy = (ctx, id, data) => invoke(ctx, "deployments", id, data);
  const inspect = (ctx, revision = ctx.scope.revision) =>
    deploy(ctx, "inspect-release", { revision }).facts;
  const previous = source.scope.revision + "-previous";

  deploy(source, "recover-path", { store: "cache" });
  deploy(source, "promote-image", { revision: previous, target: "nd-prod" });
  deploy(target, "accept-promotion", { source: "nd-dev", outcome: "success" });
  assert.equal(inspect(target)["Working directory"], "/var/www/html");
  assert.equal(inspect(target)["Stored cache path"], "/var/www/html/storage/cache.php");

  deploy(source, "rollback-traffic", { revision: previous, compatible: true });
  invoke(source, "redeploy-groups", "configure-redeploy-group", { target0: true });
  invoke(source, "redeploy-groups", "redeploy-saved-group", { outcome: "healthy" });
  assert.equal(inspect(source)["Working directory"], "/var/www/html");
  assert.equal(inspect(source)["Stored cache path"], "/workspace/storage/cache.php");
  assert.equal(inspect(source, previous)["Stored cache path"], "/var/www/html/storage/cache.php");
});

test("release evidence omits unfamiliar path values and keeps deployment phase filtering", () => {
  const { c, v, run } = setup();
  v();
  c.state.delivery.storedPaths.uploads = "/sensitive/synthetic-tenant-token";
  run("start-deployment", { commit: "main", outcome: "success" });
  const detail = run("inspect-release", { revision: c.scope.revision, phase: "deploy" });
  assert.deepEqual(detail.sections[0].rows.map(({ id }) => id), ["deploy"]);
  assert.equal(detail.facts["Stored uploads path"], "Evidence unavailable");
  assert.match(detail.facts["Redacted trace comparison"], /\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(detail), /synthetic-tenant-token/);

  const stored = c.state.delivery.releases[0];
  stored.storedPaths.cache = "/sensitive/synthetic-tenant-token";
  stored.previousPath = "/sensitive/synthetic-tenant-token";
  const historical = run("inspect-release", { revision: stored.revision });
  assert.match(historical.facts["Redacted trace comparison"], /unavailable/i);
  assert.doesNotMatch(JSON.stringify(historical), /synthetic-tenant-token/);
});
