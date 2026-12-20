import test from "node:test";
import assert from "node:assert/strict";
import { createLab } from "../../server/lab/engine.js";
import { context, world } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { views as workspace } from "../workspace/index.js";
import { views } from "./index.js";

const success = { commit: "main", outcome: "success" };

function imported(repository = "notarydash/portal", directory = "apps/web") {
  const db = world();
  const sources = workspace(context(db, "admin", "nd-dev")).find(
    (view) => view.id === "sources",
  );
  const component = sources.sections
    .find((section) => section.title === "Detected components")
    .rows.find(
      ({ cells }) =>
        cells.Repository === repository && cells.Directory === directory,
    );
  const op = sources.actions.find(({ id }) => id === "import-app");
  const defaults = Object.fromEntries(op.fields.map((f) => [f.key, f.value]));
  const values = validate(op.fields, {
    ...defaults,
    ...component.links[0].values,
  });
  const stage = op.run(values).links[0].scope;
  const ctx = context(db, "admin", stage);
  const view = () => views(ctx).find((v) => v.id === "deployments");
  const action = (id) => view().actions.find((op) => op.id === id);
  const deploy = () => action("start-deployment").run(success);
  const configure = (root, output) =>
    action("configure-build").run({
      branch: "main",
      root,
      output,
      automatic: true,
      packages: "none",
    });
  deploy();
  assert.equal(ctx.state.delivery.releases[0].status, "Deployed");
  return { ctx, view, action, deploy, configure };
}

test("manual and push builds use the imported component, even when success is requested", () => {
  const { ctx, action, view, deploy, configure } = imported();
  const { state, scope } = ctx;
  const serving = scope.revision;
  const traffic = { ...state.traffic };
  const before = { ...state.delivery.appliedConfig };
  for (const [root, output, issue] of [
    ["apps/web", "not-built-anywhere", /output directory/i],
    ["missing-custom-root", "dist", /application root/i],
    ["", "dist", /application root/i],
  ]) {
    configure(root, output);
    const staged = [...state.pending];
    assert.match(
      JSON.stringify(action("start-deployment").preview(success).warnings),
      issue,
    );
    assert.match(
      JSON.stringify(action("review-staged-deployment").preview({}).changes),
      issue,
    );
    const source = view().sections.find((s) => s.title === "Source and build")
      .rows[0];
    assert.match(source.details.validation, issue);
    const result = deploy();
    assert.equal(result.title, "Deployment failed");
    assert.equal(result.status, "failed");
    assert.match(result.detail, issue);
    assert.match(state.delivery.releases[0].reason, issue);
    assert.equal(state.delivery.releases[0].status, "Failed");
    assert.equal(scope.revision, serving);
    assert.deepEqual(state.traffic, traffic);
    assert.deepEqual(state.delivery.appliedConfig, before);
    assert.deepEqual(state.pending, staged);
  }
  for (const output of ["dist", "public", "build", "", "."]) {
    configure("apps/admin", output);
    assert.equal(deploy().status, "verified");
    assert.equal(state.delivery.appliedConfig.output, output);
    assert.equal(state.pending.length, 0);
  }
  const last = scope.revision;
  configure("apps/web", "not-produced");
  assert.match(
    JSON.stringify(
      action("push-deployment").preview({ branch: "main" }).warnings,
    ),
    /output directory/i,
  );
  assert.equal(
    action("push-deployment").run({ branch: "main" }).status,
    "failed",
  );
  assert.equal(scope.revision, last);
  assert.deepEqual(state.traffic, { [last]: 100 });
});

test("plain HTML cannot publish a portal output, and immutable artifact reuse needs no source build", () => {
  const { ctx, action, configure, deploy } = imported(
    "examples/plain-html",
    "Repository root",
  );
  const revision = ctx.scope.revision;
  configure(".", "dist");
  assert.equal(deploy().status, "failed");
  assert.equal(ctx.scope.revision, revision);
  configure(".", "");
  action("set-source-access").run({ available: false });
  const redeploy = action("redeploy");
  const plan = redeploy.preview({ revision });
  assert.doesNotMatch(
    JSON.stringify(plan),
    /issuance failed|Source and build ready/i,
  );
  assert.equal(redeploy.run({ revision }).status, "verified");
  assert.equal(
    ctx.state.delivery.releases[0].build,
    "Skipped (reused artifact)",
  );
});

test("the sandbox persists a failed build and the serving revision across requests", () => {
  const lab = createLab();
  const params = { role: "admin", scope: "nd-dev" };
  const url = (path) => new URL("http://test.invalid/api/lab" + path);
  const snapshot = () => lab("GET", url("?" + new URLSearchParams(params)));
  function submit(action, values) {
    const version = String(snapshot().version);
    const { id } = lab(
      "POST",
      url("/review"),
      { ...params, action, values },
      version,
    );
    return lab("POST", url("/apply"), { ...params, id }, version);
  }
  const source = snapshot().views.find((view) => view.id === "sources");
  const portal = source.sections
    .find((s) => s.title === "Detected components")
    .rows.find((r) => r.cells.Directory === "apps/web");
  params.scope = submit("import-app", {
    ...portal.links[0].values,
    branch: "main",
    region: "us-west1",
  }).links[0].scope;
  submit("start-deployment", success);
  const last = snapshot().scope.revision;
  submit("configure-build", {
    branch: "main",
    root: "missing-custom-root",
    output: "dist",
    automatic: false,
    packages: "none",
  });
  const failed = submit("start-deployment", success);
  assert.equal(failed.title, "Deployment failed");
  assert.equal(failed.status, "failed");
  assert.equal(Object.hasOwn(failed, "recordFailure"), false);
  const after = snapshot();
  assert.equal(after.events[0].result, "failed");
  assert.equal(after.scope.revision, last);
  assert.equal(after.stagedDeployment.count, 1);
  const history = after.views
    .find((view) => view.id === "deployments")
    .sections.find((s) => s.title === "Active and history");
  assert.equal(history.rows[0].cells.Status, "Failed");
  assert.equal(history.rows[1].cells.Revision, last);
  assert.match(
    submit("inspect-release", {
      revision: history.rows[0].cells.Revision,
      phase: "all",
    }).detail,
    /application root/i,
  );
});

test("recorded failures invalidate other reviews, remain auditable, and never consume staged settings", () => {
  const lab = createLab();
  const identity = { role: "admin", scope: "nd-dev" };
  const url = (suffix) => new URL("http://test.invalid/api/lab" + suffix);
  const get = () => lab("GET", url("?role=admin&scope=nd-dev"));
  const send = (suffix, body) =>
    lab("POST", url(suffix), { ...identity, ...body }, String(get().version));
  const review = (action, values) => send("/review", { action, values }).id;
  const submit = (action, values) =>
    send("/apply", { id: review(action, values) });
  const initial = get().scope.revision;
  submit("configure-build", {
    root: ".",
    output: "",
    packages: "none",
    branch: "main",
    automatic: true,
  });
  const build = { commit: "main", outcome: "build-failure" };
  const id = review("start-deployment", build);
  const stale = review("start-deployment", success);
  assert.throws(() => send("/apply", { id, recordFailure: true }), {
    code: 400,
  });
  const prior = get().version;
  const failed = send("/apply", { id });
  assert.equal(failed.status, "failed");
  assert.equal(Object.hasOwn(failed, "recordFailure"), false);
  assert.equal(get().version, prior + 1);
  assert.equal(get().events[0].result, "failed");
  assert.throws(() => send("/apply", { id: stale }), { code: 409 });
  assert.throws(() => send("/apply", { id }), { code: 409 });
  assert.equal(get().scope.revision, initial);
  assert.equal(get().stagedDeployment.count, 1);
  const queued = submit("start-deployment", {
    commit: "main",
    outcome: "queued",
  });
  assert.equal(queued.status, "pending");
  const releases = () =>
    get()
      .views.find((v) => v.id === "deployments")
      .sections.find((s) => s.title === "Active and history").rows;
  const revision = releases()[0].cells.Revision;
  const reconciled = submit("reconcile-deployment", {
    revision,
    outcome: "failed",
  });
  assert.equal(reconciled.status, "failed");
  assert.equal(releases()[0].cells.Status, "Failed");
  assert.equal(get().events[0].result, "failed");
  assert.equal(get().scope.revision, initial);
  assert.equal(get().stagedDeployment.count, 1);
  const partial = submit("start-deployment", {
    commit: "main",
    outcome: "post-failure",
  });
  assert.equal(partial.status, "partial");
  assert.equal(get().events[0].result, "partial");
  assert.equal(get().scope.revision, releases()[0].cells.Revision);
  assert.notEqual(get().scope.revision, initial);
  assert.equal(submit("start-deployment", success).status, "verified");
});
