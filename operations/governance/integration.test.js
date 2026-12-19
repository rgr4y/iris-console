import test from "node:test";
import assert from "node:assert/strict";
import { createLab } from "../../server/lab/engine.js";
const readURL = (path) => new URL("http://test.invalid/api/lab" + path);
function commands() {
  const lab = createLab();
  const get = (role = "admin", scope = "nd-dev") =>
    lab(
      "GET",
      readURL(
        "?role=" +
          encodeURIComponent(role) +
          "&scope=" +
          encodeURIComponent(scope),
      ),
    );
  const available = (snap) => snap.views.flatMap((v) => v.actions);
  function review(id, change = {}, role = "admin", scope = "nd-dev") {
    const snap = get(role, scope);
    const act = available(snap).find((a) => a.id === id);
    const values = Object.fromEntries(
      (act?.fields || []).map((f) => [f.key, change[f.key] ?? f.value]),
    );
    for (const f of act?.fields || [])
      if (f.when && values[f.when.key] !== f.when.value) delete values[f.key];
    const draft = lab(
      "POST",
      readURL("/review"),
      { role, scope, action: id, values },
      String(snap.version),
    );
    return {
      draft,
      apply: () =>
        lab(
          "POST",
          readURL("/apply"),
          { id: draft.id, role, scope },
          String(snap.version),
        ),
    };
  }
  const run = (...args) => review(...args).apply();
  const role = () =>
    get().roles.find((r) => r.value.startsWith("member-"))?.value;
  return { get, review, run, role, available };
}
test("invitation review is explicit, per-member exceptions enforced on actual sandbox actions and stale plans invalidated", () => {
  const { get, review, run, role, available } = commands();
  run("invite-member", { role: "On call", ceiling: "Operations" });
  assert.equal(role(), undefined);
  run("respond-invitation");
  const id = role();
  assert.ok(id);
  const allowed = available(get(id)).map((a) => a.id);
  assert.ok(allowed.includes("rollback-traffic"));
  assert.ok(allowed.includes("runtime-web-capacity"));
  for (const action of [
    "start-deployment",
    "invite-member",
    "define-role",
    "client-grant",
    "secret-create",
    "db-open",
    "billing-threshold",
    "new-stage",
    "discover",
  ]) {
    assert.ok(!allowed.includes(action));
    assert.throws(() => review(action, {}, id), { code: 403 });
  }
  assert.throws(() => get(id, "nd-prod"), { code: 403 });
  assert.throws(() => get(id, "ac-dev"), { code: 403 });
  const stale = review("runtime-web-capacity", {}, id);
  run("member-exception", { capability: "compute", decision: "Deny" });
  assert.throws(stale.apply, { code: 409 });
  assert.throws(() => review("runtime-web-capacity", {}, id), { code: 403 });
  assert.ok(!get(id).views.some((v) => v.id === "runtime-web"));
  run("member-exception", { capability: "compute", decision: "Inherit" });
  assert.doesNotThrow(() => review("runtime-web-capacity", {}, id));
  run("revise-member", {
    role: "On call",
    reach: "Application",
    ceiling: "Read only",
  });
  assert.equal(get(id, "nd-prod").scope.id, "nd-prod");
  assert.throws(() => review("rollback-traffic", {}, id), { code: 403 });
  assert.equal(JSON.stringify(get(id)).includes("support@company.test"), false);
  run("remove-member");
  assert.throws(() => get(id), { code: 403 });
  assert.throws(() => get(id, "nd-prod"), { code: 403 });
  assert.throws(() => get("member-unknown"), { code: 403 });
});
test("a member stays attached to the application identity through rename, never to its old name", () => {
  const { get, run, role } = commands();
  run("invite-member", { reach: "Application" });
  run("respond-invitation");
  const id = role();
  run("rename", { name: "New name" });
  const unrelated = run("import-app", { name: "NotaryDash" }).links[0].scope;
  assert.throws(() => get(id, unrelated), { code: 403 });
  assert.equal(get(id).scope.app, "New name");
  const other = commands();
  assert.throws(() => other.get(id), { code: 403 });
});
test("preview inheritance is explicit for environment membership and omitted from private projections", () => {
  const { get, run, role } = commands();
  run("invite-member");
  run("respond-invitation");
  const id = role();
  const child = run("new-stage", { name: "preview-iris" }).links[0].scope;
  assert.throws(() => get(id, child), { code: 403 });
  assert.equal(get(id).scope.previews, 0);
  assert.ok(
    !get(id)
      .views.find((v) => v.id === "deployments")
      .sections.some((s) => s.title === "Preview environments"),
  );
  run("revise-member", { previews: true });
  assert.equal(get(id, child).scope.environment, "preview-iris");
  assert.throws(() => get(id, "nd-prod"), { code: 403 });
});
test("deployed secret bindings are not inherited or activated on failure and staged rotation can be unlinked", () => {
  const { get, run } = commands();
  const links = () =>
    get().views.find((v) => v.id === "shared-secrets").sections[0].rows[0]
      .details.bindings;
  run("secret-create");
  run("secret-link");
  const child = run("new-stage").links[0].scope;
  assert.deepEqual(
    links().map((x) => x.id),
    ["nd-dev"],
  );
  assert.equal(
    get("admin", child).views.find((v) => v.id === "shared-secrets").sections[1]
      .rows.length,
    0,
  );
  run("start-deployment", { outcome: "build-failure" });
  assert.equal(links()[0].active, null);
  run("start-deployment");
  assert.equal(links()[0].active, 1);
  run("secret-link", { target: "nd-prod" });
  run("secret-rotate");
  assert.equal(links()[0].pending, "v2");
  assert.equal(links()[1].pending, "v2");
  run("start-deployment", {}, "operator", "nd-prod");
  assert.equal(links()[1].active, 2);
  assert.equal(links()[0].active, 1);
  run("secret-unlink");
  run("start-deployment");
  assert.deepEqual(
    links().map((x) => x.id),
    ["nd-prod"],
  );
  assert.ok(!get("viewer").views.some((v) => v.id === "shared-secrets"));
});
test("finance access is explicit and rate sources are fixed, without access to delivery or resource internals", () => {
  const { get, review, run } = commands();
  const finance = get("finance");
  for (const id of ["usage", "invoices", "forecast", "limits"])
    assert.ok(finance.views.some((v) => v.id === id));
  assert.equal(finance.stack, undefined);
  assert.equal(
    finance.views.some((v) => v.id === "deployments"),
    false,
  );
  assert.throws(() => review("billing-threshold", {}, "operator"), {
    code: 403,
  });
  assert.throws(() => review("usage-filter", {}, "viewer"), { code: 403 });
  assert.deepEqual(
    finance.views.find((v) => v.id === "forecast").links.map((x) => x.href),
    [
      "https://cloud.google.com/run/pricing",
      "https://cloud.google.com/products/calculator",
    ],
  );
  const result = run(
    "estimate-month",
    {
      scenario: "Custom",
      hours: 100,
      workers: 2,
      cpu: 1,
      memory: 2,
      storage: 0,
      cache: 0,
      db: 0,
    },
    "operator",
  );
  assert.equal(result.facts.Forecast, "$31.00");
});

test("revoked clients cannot regain another organization by visiting it after reconnect", () => {
  const { run, get } = commands();
  run("client-revoke", { client: "cli" });
  run("client-reconnect", { client: "cli" }, "admin", "ac-dev");
  for (const [scope, access] of [
    ["nd-dev", "No access"],
    ["ac-dev", "Read only"],
  ]) {
    const client = get("admin", scope)
      .views.find((v) => v.id === "clients")
      .sections[0].rows.find((r) => r.id === "cli");
    assert.equal(client.details.effectiveAccess, access);
  }
});
test("removing the parent of a preview invalidates its derived access, including direct URLs", () => {
  const { get, run, role } = commands();
  const master = run("template-app").links[0].scope;
  const child = run("new-stage", { name: "preview-test" }, "admin", master)
    .links[0].scope;
  run("invite-member", { previews: true }, "admin", master);
  run("respond-invitation", {}, "admin", master);
  const id = role();
  assert.equal(get(id, child).scope.id, child);
  run("remove-stage", { target: master, confirmation: master });
  assert.throws(() => get(id, child), { code: 403 });
});

test("queued releases retain resolved secret versions through restaging and rollback", () => {
  const { get, run } = commands();
  const releases = (role = "admin", scope = "nd-dev") =>
    get(role, scope).views
      .find((view) => view.id === "deployments")
      .sections.find((section) => section.title === "Active and history").rows;
  const binding = () =>
    get().views.find((view) => view.id === "shared-secrets").sections[1].rows[0]
      .cells;

  const initial = get().scope.revision;
  assert.equal(releases().find(({ id }) => id === initial).details.secretReferenceVersions, "Unknown");
  run("secret-create");
  run("secret-link");
  const key = binding().Reference;
  run("start-deployment", { outcome: "queued" });
  const queued = releases().find((row) => row.status === "Queued").id;
  run("secret-rotate");
  run("reconcile-deployment", { revision: queued, outcome: "success" });
  assert.equal(binding().Active, "v1");
  assert.equal(binding().Pending, "v2");
  assert.throws(() => run("rollback-traffic", { revision: initial, compatible: true }), /unknown secret versions/i);
  assert.deepEqual(releases().find(({ id }) => id === queued).details.secretReferenceVersions, { [key]: 1 });
  assert.deepEqual(releases("operator").find(({ id }) => id === queued).details.secretReferenceVersions, [1]);
  assert.ok(!JSON.stringify(releases("operator")).includes(key));
  assert.ok(releases("admin", "nd-prod").every(({ id }) => id !== queued));

  run("start-deployment");
  assert.equal(binding().Active, "v2");
  run("secret-unlink");
  run("rollback-traffic", { revision: queued, compatible: true });
  assert.equal(binding().Active, "v1");
  assert.equal(binding().Pending, "Unlink");
  run("start-deployment");
  assert.equal(
    get().views.find((view) => view.id === "shared-secrets").sections[1].rows.length,
    0,
  );
});
