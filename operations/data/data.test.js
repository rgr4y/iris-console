import { test } from "node:test";
import assert from "node:assert/strict";
import { world, context } from "../../server/lab/sample.js";
import { validate, readers } from "../../server/lab/kit.js";
import { views } from "./index.js";
function setup(role = "admin", db = world(), scope = "nd-dev") {
  const ctx = context(db, role, scope);
  const page = (id) => views(ctx).find((v) => v.id === id);
  const run = (id, provided = {}) => {
    const a = views(ctx)
      .flatMap((v) => v.actions)
      .find((x) => x.id === id);
    assert.ok(a, "Missing " + id);
    if (!a.roles.includes(role))
      throw Object.assign(Error("Not authorized"), { code: 403 });
    const v = Object.fromEntries(
      a.fields.map((f) => [f.key, provided[f.key] ?? f.value]),
    );
    for (const f of a.fields)
      if (f.when && v[f.when.key] !== f.when.value) delete v[f.key];
    return a.run(validate(a.fields, v));
  };
  return { ctx, page, run, db };
}
test("database provisioning keeps capacity, placement and application attachment separate", () => {
  const { run, ctx, db } = setup();
  assert.throws(() => run("db-new", { name: "mysql-main" }), { code: 409 });
  assert.throws(() =>
    run("db-new", { engine: "Serverless Postgres", minimum: 3, maximum: 1 }),
  );
  run("db-new", { name: "orders-pg", engine: "Serverless Postgres" });
  assert.equal(
    run("dependency-stage", { resource: "orders-pg" }).status,
    "pending",
  );
  assert.equal(run("dependency-apply", { probe: "Failed" }).status, "failed");
  assert.equal(run("dependency-apply").facts.Active, "orders-pg");
  run("db-open", { instance: "orders-pg" });
  assert.equal(
    run("db-postgres", { mode: "Suspend" }).facts.State,
    "Suspended",
  );
  assert.throws(() => run("dependency-stage", { resource: "orders-pg" }), {
    code: 409,
  });
  assert.equal(run("db-postgres", { mode: "Resume" }).facts.State, "Ready");
  run("db-new", { name: "remote-sql", region: "us-east1" });
  assert.throws(() => run("dependency-stage", { resource: "remote-sql" }), {
    code: 409,
  });
  assert.throws(() =>
    setup("admin", db, "ac-dev").run("db-open", { instance: "orders-pg" }),
  );
  assert.throws(() => setup("viewer", db).run("db-new"), { code: 403 });
});
test("storage growth caps and window start are independent of engine upgrade outcome", () => {
  const { run, page } = setup();
  assert.throws(() => run("db-capacity", { storage: 15 }));
  assert.throws(() => run("db-capacity", { cap: 420 }));
  run("db-capacity", { cap: 550 });
  assert.equal(run("db-grow").facts.Allocated, "550 GB");
  assert.throws(() => run("db-grow"), { code: 409 });
  assert.throws(() => run("db-maintenance", { exposure: "Public" }));
  run("db-maintenance", { exposure: "Private" });
  assert.throws(() => run("db-upgrade", { backup: false }));
  assert.equal(run("db-upgrade", { backup: true }).status, "pending");
  assert.throws(() => run("db-rotate"), { code: 409 });
  assert.equal(
    run("db-upgrade-check", { step: "Window opened" }).status,
    "pending",
  );
  assert.equal(
    run("db-upgrade-check", { step: "Failed" }).facts.State,
    "Ready",
  );
  run("db-upgrade", { backup: true });
  run("db-upgrade-check", { step: "Window opened" });
  assert.equal(
    run("db-upgrade-check", { step: "Healthy" }).facts.Engine,
    "MySQL 8.4",
  );
  assert.ok(!page("databases").actions.some((a) => a.id === "db-upgrade"));
});
test("user grants require explicit databases, deny writes, preserve independent users during rotation", () => {
  const { run, page } = setup();
  run("db-add-schema", { name: "invoice" });
  assert.throws(() => run("db-user", { databases: "invalid" }));
  assert.throws(() => run("db-user", { databases: "invoice", confirm: false }));
  run("db-user", { user: "reports", databases: "invoice", confirm: true });
  assert.throws(
    () =>
      run("db-user", { user: "reports", databases: "invoice", confirm: true }),
    { code: 409 },
  );
  assert.equal(
    run("db-user-test", { user: "reports", schema: "invoice", method: "Read" })
      .facts.Decision,
    "Allowed",
  );
  assert.equal(
    run("db-user-test", { user: "reports", schema: "invoice", method: "Write" })
      .facts.Decision,
    "Denied",
  );
  assert.equal(
    run("db-user-test", { user: "reports", schema: "app" }).facts.Decision,
    "Denied",
  );
  run("db-user", {
    user: "writer",
    databases: "invoice,app",
    access: "Read and write",
    confirm: true,
  });
  assert.equal(
    run("db-user-test", { user: "writer", schema: "invoice", method: "Write" })
      .facts.Decision,
    "Allowed",
  );
  run("db-rotate");
  assert.equal(run("db-consumer").facts.Version, "v2");
  assert.equal(
    page("db-users").sections[1].rows.find((r) => r.id === "writer").cells
      .Version,
    "v1",
  );
  assert.throws(() => setup("operator").run("db-user"), { code: 403 });
});
test("snapshot restore is isolated until verified, export read-back and cleanup gated", () => {
  const { run, ctx } = setup();
  run("db-snapshot", { name: "safepoint" });
  assert.throws(() => run("db-restore", { name: "mysql-main" }), { code: 409 });
  assert.equal(
    run("db-restore", { name: "recovery", backup: "safepoint" }).status,
    "pending",
  );
  assert.throws(() => run("dependency-stage", { resource: "recovery" }), {
    code: 409,
  });
  assert.equal(
    run("db-reconcile", { target: "recovery", observation: "Mismatch" }).status,
    "pending",
  );
  run("db-reconcile", { target: "recovery", observation: "Matches" });
  assert.throws(() =>
    run("db-export", { target: "recovery", approved: false }),
  );
  run("db-export", { target: "recovery", approved: true });
  assert.equal(
    run("db-cleanup", { target: "recovery", confirm: "recovery" }).facts.Access,
    "Removed",
  );
  assert.ok(!ctx.org.data.databases.some((d) => d.name === "recovery"));
  assert.ok(
    ctx.org.data.databases.find((d) => d.name === "mysql-main").clients[
      "nd-dev"
    ],
  );
});
test("a stale binding cannot attach a replacement recovery copy with the same name", () => {
  const { run, ctx } = setup();
  const resource = "recovery-copy";
  const makeCopy = () => {
    const result = run("db-restore", { name: resource, backup: "nightly" });
    run("db-reconcile", { target: resource, observation: "Matches" });
    return result.facts.Operation;
  };
  const originalOperation = makeCopy();
  run("db-export", { target: resource, approved: true });
  run("dependency-stage", { resource });
  run("db-cleanup", { target: resource, confirm: resource });
  assert.throws(() => run("dependency-apply"), { code: 409 });
  assert.notEqual(makeCopy(), originalOperation);
  assert.throws(() => run("dependency-apply"), { code: 409 });
  const databases = ctx.org.data.databases;
  assert.ok(
    databases.find(({ name }) => name === "mysql-main").clients["nd-dev"],
  );
  assert.deepEqual(databases.find(({ name }) => name === resource).clients, {});
  run("dependency-stage", { resource });
  assert.equal(run("dependency-apply").facts.Active, resource);
});
test("Postgres point-in-time restore enforces the recoverable interval", () => {
  const { run } = setup();
  run("db-open", { instance: "reports-pg" });
  assert.throws(() => run("db-restore", { point: "2000-10-01T01:00:00Z" }));
  assert.throws(() => run("db-restore", { point: "not a date" }));
  assert.equal(run("db-restore", { name: "pg-recovered" }).status, "pending");
  assert.equal(
    run("db-reconcile", { target: "pg-recovered" }).status,
    "verified",
  );
});
test("bucket policy, workload identity and simulated client access are independent", () => {
  const { run } = setup();
  assert.throws(() =>
    run("bucket-new", { jurisdiction: "EU", region: "us-west1" }),
  );
  run("bucket-new");
  assert.throws(() =>
    run("bucket-visibility", { access: "Public", confirm: false }),
  );
  run("bucket-visibility", { access: "Private" });
  assert.equal(
    run("bucket-check", { identity: "Anonymous" }).facts.Access,
    "Denied",
  );
  assert.throws(() => run("bucket-key", { identity: "Available" }));
  run("bucket-key", { identity: "Unsupported", key: "reader" });
  assert.equal(
    run("bucket-client", { key: "reader", method: "PUT" }).facts.Access,
    "Denied",
  );
  run("bucket-key", {
    identity: "Unsupported",
    key: "writer",
    access: "Read and write",
    replace: "reader",
  });
  assert.equal(
    run("bucket-client", { key: "writer", method: "PUT" }).facts.Access,
    "Allowed",
  );
  assert.equal(
    run("bucket-client", { key: "reader", method: "GET" }).facts.Access,
    "Revoked",
  );
  assert.throws(() => run("bucket-cors", { origins: "*" }));
  run("bucket-cors", { origins: "https://portal.test" });
  assert.equal(
    run("bucket-preflight", { origin: "https://portal.test" }).facts.CORS,
    "Allowed",
  );
  assert.equal(
    run("bucket-preflight", { origin: "https://other.test" }).facts.CORS,
    "Denied",
  );
  assert.equal(
    run("bucket-preflight", { origin: "https://portal.test", method: "DELETE" })
      .facts.CORS,
    "Denied",
  );
  assert.equal(
    run("bucket-check", { identity: "Anonymous" }).facts.Access,
    "Denied",
  );
});
test("cache eviction and realtime capacity are measured separately", () => {
  const { run } = setup();
  assert.throws(() => run("cache-scale", { size: 1, eviction: false }), {
    code: 409,
  });
  assert.equal(
    run("cache-scale", { size: 1, eviction: true }).facts.Clients,
    "Reconnected",
  );
  assert.throws(() => run("socket-new", { ping: 60, timeout: 10 }));
  run("socket-new", { name: "tickets", origins: "https://client.test" });
  assert.throws(() =>
    run("socket-quota", {
      distribution: "Custom",
      limits: "main=90,tickets=20",
      capacity: 100,
    }),
  );
  run("socket-quota", {
    distribution: "Custom",
    limits: "main=90,tickets=10",
    capacity: 100,
  });
  assert.equal(
    run("socket-check", {
      app: "tickets",
      origin: "https://client.test",
      count: 11,
    }).facts.Connection,
    "Over quota",
  );
  assert.equal(
    run("socket-check", {
      app: "tickets",
      origin: "https://client.test",
      count: 3,
    }).facts.Connection,
    "Reconnected",
  );
  assert.equal(
    run("socket-check", { app: "tickets", origin: "https://unexpected.test" })
      .facts.Connection,
    "Denied",
  );
});

test("Postgres recovery uses recorded historical datasets and isolates later changes", () => {
  const { run, ctx, db } = setup();
  run("db-open", { instance: "reports-pg" });
  const source = ctx.org.data.databases.find(
    (item) => item.name === "reports-pg",
  );
  const first = source.history[0];
  const second = source.history[1];
  assert.throws(() =>
    run("db-restore", {
      name: "too-early",
      point: new Date(Date.parse(first.at) - 1).toISOString(),
    }),
  );
  run("db-restore", { name: "old-copy", point: first.at });
  run("db-restore", { name: "new-copy", point: second.at });
  run("db-add-schema", { name: "invoices" });
  const changed = source.history.at(-1);
  run("db-restore", { name: "schema-copy", point: changed.at });
  source.records = 9999;
  source.schemas.push("later");
  for (const target of ["old-copy", "new-copy", "schema-copy"])
    run("db-reconcile", { target, observation: "Matches" });
  const copy = (name) =>
    ctx.org.data.databases.find((item) => item.name === name);
  assert.equal(copy("old-copy").records, 1200);
  assert.equal(copy("new-copy").records, 1246);
  assert.deepEqual(copy("new-copy").schemas, ["app"]);
  assert.deepEqual(copy("schema-copy").schemas, ["app", "invoices"]);
  assert.deepEqual(copy("schema-copy").clients, {});
  assert.throws(() =>
    setup("admin", db, "ac-dev").run("db-reconcile", { target: "schema-copy" }),
  );
});

test("dedicated grant updates and revocation are reviewed and independently probed", () => {
  const { run, page, db } = setup();
  run("db-add-schema", { name: "billing" });
  run("db-add-schema", { name: "analytics" });
  const user = "auditor";
  run("db-user", { user, databases: "billing", confirm: true });
  const grant = {
    user,
    access: "Read and write",
    databases: "analytics",
    confirm: true,
    provider: "Complete",
  };
  const testAccess = (schema, method) =>
    run("db-user-test", { user, schema, method }).facts.Decision;
  const edit = page("db-users").actions.find(
    (action) => action.id === "db-user-update",
  );
  assert.deepEqual(edit.preview(grant).changes, {
    Principal: user,
    Before: { Permission: "Read only", Databases: "billing" },
    After: { Permission: "Read and write", Databases: "analytics" },
  });
  assert.match(edit.preview(grant).target, /notarydash\/instances\//);
  assert.equal(testAccess("billing", "Write"), "Denied");
  assert.throws(() => edit.preview({ ...grant, databases: "unknown" }));
  assert.throws(() => run("db-user-update", { ...grant, confirm: false }));
  assert.equal(
    run("db-user-update", { ...grant, provider: "Partial failure" }).status,
    "failed",
  );
  assert.equal(testAccess("billing", "Read"), "Allowed");
  assert.equal(testAccess("analytics", "Write"), "Denied");
  run("db-user-update", grant);
  assert.equal(testAccess("billing", "Read"), "Denied");
  assert.equal(testAccess("analytics", "Write"), "Allowed");

  const revoke = page("db-users").actions.find(
    (action) => action.id === "db-user-revoke",
  );
  assert.deepEqual(revoke.preview({ user }).changes.After, {
    Permission: "Revoked",
    Databases: "None",
  });
  const operator = setup("operator", db);
  assert.throws(() => operator.run("db-user-update", grant), { code: 403 });
  assert.throws(() => operator.run("db-user-revoke", { user }), { code: 403 });
  assert.equal(
    run("db-user-revoke", { user, provider: "Partial failure" }).status,
    "failed",
  );
  assert.equal(testAccess("analytics", "Read"), "Allowed");
  run("db-user-revoke", { user });
  assert.equal(testAccess("analytics", "Read"), "Denied");
  assert.equal(testAccess("analytics", "Write"), "Denied");
  assert.equal(
    page("db-users").sections[1].rows.find((row) => row.id === user).status,
    "Revoked",
  );
  assert.throws(() => run("db-user-update", grant));
  assert.throws(() =>
    setup("admin", db, "ac-dev").run("db-user-revoke", { user }),
  );
});

test("Postgres recovery validates the exact UTC calendar before looking up history", () => {
  const { run, ctx, page } = setup();
  run("db-open", { instance: "reports-pg" });
  const source = ctx.org.data.databases.find(
    (item) => item.name === "reports-pg",
  );
  source.window = {
    earliest: "2023-01-01T00:00:00.000Z",
    latest: "2024-03-02T00:00:00.000Z",
  };
  source.history = [
    { at: source.window.earliest, records: 7, schemas: ["app"] },
  ];
  const restore = page("backups").actions.find(
    (action) => action.id === "db-restore",
  );
  const count = ctx.org.data.databases.length;
  for (const point of [
    "2024-02-30T00:00:00Z",
    "2023-02-29T00:00:00Z",
    "2024-02-28T24:00:00Z",
    "2024-02-29T00:00:60Z",
    "2024-02-29T00:00:00+00:00",
    "2024-02-29T00:00:00+25:00",
    "2024-02-29",
  ]) {
    assert.throws(
      () => restore.preview({ name: "invalid-copy", point }),
      /valid calendar/,
    );
    assert.throws(
      () => run("db-restore", { name: "invalid-copy", point }),
      /valid calendar/,
    );
  }
  assert.throws(
    () =>
      run("db-restore", {
        name: "invalid-copy",
        point: "2024-03-02T00:00:00.001Z",
      }),
    /recoverable window/,
  );
  assert.equal(ctx.org.data.databases.length, count);
  run("db-restore", { name: "leap-copy", point: "2024-02-29T12:00:00.1Z" });
  run("db-restore", { name: "latest-copy", point: "2024-03-02T00:00:00Z" });
  assert.equal(ctx.org.data.databases.length, count + 2);
});
