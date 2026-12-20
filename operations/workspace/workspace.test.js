import test from "node:test";
import assert from "node:assert/strict";
import { context, world } from "../../server/lab/sample.js";
import { views } from "./index.js";
import { buildSourceError, manifestsFor } from "./manifests.js";
import { views as deliveryViews } from "../delivery/index.js";
import { views as runtimeViews } from "../runtime/index.js";
import { validate } from "../../server/lab/kit.js";
function run(c, id, data = {}, catalog = views) {
  const act = catalog(c)
    .flatMap((v) => v.actions)
    .find((a) => a.id === id);
  assert.ok(act, id);
  const input = Object.fromEntries(
    act.fields.map((f) => [f.key, data[f.key] ?? f.value]),
  );
  for (const f of act.fields)
    if (f.when && input[f.when.key] !== f.when.value) delete input[f.key];
  return act.run(validate(act.fields, input));
}
test("adoption retains an immutable identity, refuses reassignment and reconciles disappearance", () => {
  const db = world(),
    c = context(db, "operator", "nd-dev");
  const first = run(c, "adopt");
  assert.equal(first.status, "verified");
  assert.equal(run(c, "adopt").facts.Service, first.facts.Service);
  assert.throws(() => run(context(db, "operator", "nd-prod"), "adopt"), {
    code: 409,
  });
  assert.throws(() => run(c, "discover", { region: "us-east1" }), {
    code: 403,
  });
  assert.equal(
    run(c, "discover", { region: "us-central1" }).sections[0].rows.length,
    0,
  );
  assert.equal(
    run(c, "discover", { region: "europe-west1" }).status,
    "unknown",
  );
  run(c, "sync-mapping", { availability: "Missing" });
  const entry = views(c)[0].sections.find((s) => s.title === "Service mappings")
    .rows[0];
  assert.equal(entry.status, "Unresolved");
  assert.equal(entry.details.identity, first.facts.Service);
  assert.equal(run(context(db, "admin", "ac-dev"), "adopt").status, "verified");
});
test("new applications, replicas and removals are separated by project and identity", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  assert.throws(() => run(c, "import-app", { repo: "Disconnected" }), {
    code: 409,
  });
  assert.throws(() => run(c, "import-app", { repo: "Restricted" }), {
    code: 403,
  });
  assert.throws(() => run(c, "import-app", { mode: "Static", output: "../x" }));
  assert.equal(
    run(c, "import-app", { mode: "Static", output: "missing" }).status,
    "failed",
  );
  assert.equal(db.scopes.length, 3);
  const imported = run(c, "import-app", { mode: "Static", output: "dist" });
  const id = imported.links[0].scope;
  assert.equal(db.states[id].source.output, "dist");
  assert.throws(
    () => run(c, "import-app", { mode: "Static", output: "dist" }),
    { code: 409 },
  );
  const created = run(c, "template-app");
  assert.equal(created.status, "verified");
  assert.throws(() => run(c, "new-stage", { database: "Shared" }));
  const replica = run(c, "new-stage");
  const target = replica.links[0].scope;
  assert.equal(
    db.states[target].workspace.plan.database,
    "New · scale to zero",
  );
  assert.notEqual(db.states[target], c.state);
  assert.throws(() =>
    run(c, "remove-stage", { target, confirmation: "wrong" }),
  );
  run(c, "remove-stage", { target, confirmation: target });
  assert.ok(!db.scopes.find((s) => s.id === target));
  assert.throws(() =>
    run(c, "remove-stage", { target: "nd-prod", confirmation: "nd-prod" }),
  );
  run(c, "rename", { name: "Ink Pro" });
  assert.equal(db.scopes.find((s) => s.id === "nd-prod").app, "Ink Pro");
  assert.equal(db.scopes.find((s) => s.id === "ac-dev").app, "Acme Portal");
});
test("retirement blocks routed stages at zero requests and accepts an explicitly stopped stage", () => {
  const db = world();
  const admin = context(db, "admin", "nd-dev");
  const target = run(admin, "template-app").links[0].scope;
  const created = context(db, "admin", target);
  const sibling = run(created, "new-stage").links[0].scope;
  run(created, "start-deployment", {}, deliveryViews);
  assert.equal(created.scope.requests, 0);
  assert.deepEqual(created.state.traffic, { [created.scope.revision]: 100 });

  const remove = {
    target: sibling,
    confirmation: sibling,
    mode: "Application",
  };
  const requester = context(db, "admin", "nd-dev");
  const retirement = views(requester)
    .flatMap((view) => view.actions)
    .find((action) => action.id === "remove-stage");
  assert.throws(() => retirement.preview(remove), { code: 409 });
  assert.throws(() => run(requester, "remove-stage", remove), { code: 409 });
  assert.throws(
    () => run(requester, "remove-stage", { target, confirmation: target }),
    { code: 409 },
  );

  run(created, "runtime-environment-lifecycle", {}, runtimeViews);
  assert.deepEqual(created.state.traffic, { [created.scope.revision]: 100 });
  created.scope.requests = 12;
  assert.equal(retirement.preview(remove).changes["Effective traffic"], "None");
  assert.equal(run(requester, "remove-stage", remove).status, "verified");
  assert.ok(
    !db.scopes.some((scope) => scope.id === target || scope.id === sibling),
  );
  assert.ok(db.scopes.some((scope) => scope.id === "nd-dev"));
});
test("organization requires a distinct name and explicit setup before project use", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  assert.throws(() => run(c, "new-org", { name: "NotaryDash" }));
  assert.throws(() => run(c, "new-org", { name: "!" }));
  assert.equal(run(c, "new-org").status, "verified");
  assert.equal(db.scopes.length, 3);
  assert.match(
    views(c)
      .find((v) => v.id === "organizations")
      .sections[0].rows.at(-1).status,
    /setup/i,
  );
});

test("org setup status follows an administrator without leaking to operators", () => {
  const db = world(),
    start = context(db, "admin", "nd-dev");
  run(start, "new-org");
  const other = context(db, "admin", "ac-dev");
  assert.equal(
    views(other)
      .find((x) => x.id === "organizations")
      .sections[0].rows.at(-1).status,
    "Plan setup required",
  );
  assert.deepEqual(context(db, "operator", "nd-dev").organizations, []);
});
test("source detection prefills distinct monorepo roots and static-only hosting", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  const choices = views(c)
    .find((x) => x.id === "sources")
    .sections.find((x) => x.title === "Detected components").rows;
  const [web, admin] = choices.filter(
    (x) => x.cells.Repository === "notarydash/portal",
  );
  const html = choices.find(
    (x) => x.cells.Repository === "examples/plain-html",
  );
  assert.equal(html.links[0].values.output, "");
  assert.throws(() =>
    run(c, "import-app", {
      repo: "examples/plain-html",
      mode: "Process",
      runtime: "HTML",
    }),
  );
  const site = run(c, "import-app", html.links[0].values).links[0].scope;
  assert.equal(db.states[site].source.mode, "Static");
  for (const item of [web, admin]) {
    const stage = run(c, "import-app", item.links[0].values).links[0].scope;
    assert.equal(db.states[stage].source.root, item.cells.Directory);
    assert.equal(db.states[stage].source.output, "dist");
    const x = context(db, "admin", stage),
      clone = run(x, "new-stage").links[0].scope;
    db.states[clone].source.root = "different";
    assert.equal(db.states[stage].source.root, item.cells.Directory);
    assert.equal(db.states[clone].source.branch, "staging");
  }
  assert.throws(() =>
    run(c, "import-app", { repo: "notarydash/portal", root: "apps/invalid" }),
  );
});

test("repository, replica and service inventory boundaries follow the active project", () => {
  const db = world();
  const nd = context(db, "admin", "nd-dev");
  const acme = context(db, "admin", "ac-dev");
  const source = (ctx) => views(ctx).find((view) => view.id === "sources");
  const acmeSources = source(acme);
  assert.doesNotMatch(JSON.stringify(acmeSources), /notarydash\//);
  assert.equal(
    acmeSources.sections[1].rows[0].details.repository,
    "acme-labs/portal",
  );
  const operation = acmeSources.actions.find(({ id }) => id === "import-app");
  const importValues = Object.fromEntries(
    operation.fields.map(({ key, value }) => [key, value]),
  );
  const before = db.scopes.length;
  assert.throws(
    () => operation.run({ ...importValues, repo: "notarydash/signing" }),
    { code: 403 },
  );
  assert.throws(
    () => operation.preview({ ...importValues, repo: "notarydash/portal" }),
    { code: 403 },
  );
  assert.throws(() => operation.run({ ...importValues, repo: "Restricted" }), {
    code: 403,
  });
  assert.throws(
    () => operation.run({ ...importValues, repo: "Disconnected" }),
    { code: 409 },
  );
  assert.equal(db.scopes.length, before);

  const defaults = run(acme, "new-stage").links[0].scope;
  assert.equal(db.states[defaults].source.repository, "acme-labs/portal");
  assert.equal(importValues.runtime, "Node 22");
  assert.equal(importValues.mode, "Static");
  assert.equal(importValues.output, "dist");
  assert.equal(
    operation.preview(importValues).changes["Detected file"],
    "package.json",
  );
  assert.throws(
    () => operation.run({ ...importValues, runtime: "PHP 8.4" }),
    /supported by the selected component/,
  );
  const imported = run(acme, "import-app").links[0].scope;
  assert.deepEqual(db.states[imported].source, {
    repository: "acme-labs/portal",
    branch: "main",
    root: "",
    mode: "Static",
    runtime: "Node 22",
    output: "dist",
  });
  const processStage = run(acme, "import-app", {
    name: "Acme Process",
    mode: "Process",
  }).links[0].scope;
  assert.equal(db.states[processStage].source.mode, "Process");
  assert.equal(db.states[processStage].source.output, "");
  const clone = run(context(db, "admin", imported), "new-stage").links[0].scope;
  assert.equal(db.states[clone].source.repository, "acme-labs/portal");
  assert.equal(db.states[clone].source.mode, "Static");
  acme.state.source = { repository: "notarydash/web", mode: "Static" };
  assert.doesNotMatch(JSON.stringify(source(acme)), /notarydash\//);
  assert.throws(() => run(acme, "new-stage", { name: "contaminated-source" }), {
    code: 403,
  });
  const blank = run(acme, "new-stage", { name: "blank-stage", mode: "Blank" })
    .links[0].scope;
  assert.equal(db.states[blank].source.repository, "Unlinked");

  const service = nd.scope.resource.split("/").at(-1);
  assert.equal(acme.scope.resource.split("/").at(-1), service);
  const inventory = (ctx) => run(ctx, "discover").sections[0].rows;
  assert.ok(inventory(nd).some(({ id }) => id === "notarydash-api"));
  assert.ok(!inventory(acme).some(({ id }) => id === "notarydash-api"));
  for (const ctx of [nd, acme]) {
    const choice = inventory(ctx).find(({ id }) => id === service);
    assert.equal(choice.cells.Identity, ctx.scope.resource);
    assert.equal(
      run(ctx, "adopt", choice.links[0].values).facts.Service,
      ctx.scope.resource,
    );
  }
  const adopt = views(acme)[0].actions.find(({ id }) => id === "adopt");
  assert.throws(
    () =>
      adopt.run({ project: "notarydash", region: acme.scope.region, service }),
    { code: 403 },
  );
  assert.throws(
    () =>
      adopt.run({
        project: acme.scope.project,
        region: acme.scope.region,
        service: "notarydash-api",
      }),
    { code: 409 },
  );
});

test("imports only produced output and tags the scoped Statamic fixture", () => {
  const db = world();
  const nd = context(db, "admin", "nd-dev");
  const acme = context(db, "admin", "ac-dev");
  const html = {
    repo: "examples/plain-html",
    name: "HTML example",
    runtime: "HTML",
    mode: "Static",
  };
  assert.equal(
    run(nd, "import-app", { ...html, output: "dist" }).status,
    "failed",
  );
  assert.equal(db.scopes.length, 3);
  const statamic = {
    repo: "examples/statamic",
    name: "Statamic example",
    runtime: "PHP 8.4",
    mode: "Process",
  };
  const importAction = views(acme)
    .find(({ id }) => id === "sources")
    .actions.find(({ id }) => id === "import-app");
  assert.throws(() => importAction.run(statamic), { code: 403 });
  const created = run(nd, "import-app", statamic).links[0].scope;
  assert.equal(db.states[created].source.framework, "Statamic");
  const preview = views(nd)
    .find(({ id }) => id === "sources")
    .actions.find(({ id }) => id === "import-app")
    .preview({
      ...statamic,
      root: ".",
      name: "Dot Statamic",
    });
  assert.equal(preview.changes["Detected file"], "composer.json");
  assert.equal(preview.changes["Build and runtime root"], "/");
  const dot = run(nd, "import-app", {
    ...statamic,
    root: ".",
    name: "Dot Statamic",
  }).links[0].scope;
  assert.equal(db.states[dot].source.root, "");
  assert.equal(db.states[dot].source.framework, "Statamic");
  const htmlDot = run(nd, "import-app", {
    ...html,
    root: ".",
    output: ".",
  }).links[0].scope;
  assert.equal(db.states[htmlDot].source.output, "");
  const ordinary = run(nd, "import-app").links[0].scope;
  assert.equal(db.states[ordinary].source.framework, undefined);
});

test("build overrides are checked against the selected project's manifest", () => {
  const portal = {
    repository: "notarydash/portal",
    root: "apps/web",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
  };
  for (const output of ["", "dist", "public", "build"]) {
    assert.equal(
      buildSourceError("notarydash", portal, { root: "apps/admin", output }),
      "",
    );
  }
  for (const root of ["", "apps/missing", "../web", "/apps/web"]) {
    assert.match(
      buildSourceError("notarydash", portal, { root }),
      /root|relative/,
    );
  }
  assert.match(
    buildSourceError("notarydash", portal, { output: "not-built-anywhere" }),
    /not produced/,
  );
  assert.match(buildSourceError("acme-labs", portal), /authorized inventory/);
  assert.match(
    buildSourceError("notarydash", {
      ...portal,
      repository: "notarydash/unknown",
    }),
    /authorized inventory/,
  );
  const html = {
    repository: "examples/plain-html",
    root: "",
    runtime: "HTML",
    mode: "Static",
    output: "",
  };
  assert.equal(
    buildSourceError("notarydash", html, { root: ".", output: "" }),
    "",
  );
  assert.match(
    buildSourceError("notarydash", html, { output: "public" }),
    /not produced/,
  );
  assert.ok(!manifestsFor("acme-labs").some((entry) => entry.framework));
});

test("template creation cannot shadow a project fixture repository", () => {
  const db = world();
  const nd = context(db, "admin", "nd-dev");
  for (const repo of ["portal", "signing", "web"]) {
    assert.throws(
      () => run(nd, "template-app", { template: "Static HTML", repo }),
      { code: 409 },
    );
    assert.match(
      buildSourceError("notarydash", {
        repository: "notarydash/" + repo,
        root: "",
        runtime: "Static HTML",
        mode: "Static",
        output: "",
      }),
      /root|runtime|inventory/,
    );
  }
  const id = run(nd, "template-app", {
    template: "Static HTML",
    repo: "new-html-example",
  }).links[0].scope;
  assert.equal(buildSourceError("notarydash", db.states[id].source), "");
});
