import { test } from "node:test";
import assert from "node:assert/strict";
import { context, world } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { views } from "./index.js";
function network(role = "admin", db = world(), id = "nd-dev") {
  const ctx = context(db, role, id);
  const run = (name, initial = {}) => {
    const a = views(ctx)
      .flatMap((v) => v.actions)
      .find((a) => a.id === name);
    assert.ok(a, "Missing action: " + name);
    if (!a.roles.includes(role))
      throw Object.assign(Error("role"), { code: 403 });
    const v = Object.fromEntries(
      a.fields.map((f) => [f.key, initial[f.key] ?? f.value]),
    );
    for (const f of a.fields)
      if (f.when && v[f.when.key] !== f.when.value) delete v[f.key];
    return a.run(validate(a.fields, v));
  };
  return { ctx, run, find: (id) => views(ctx).find((v) => v.id === id) };
}
test("route ownership, DNS, TLS, primary and detachment are separate steps", () => {
  const db = world();
  const { run, find } = network("admin", db);
  const host = "sign.example.test";
  assert.throws(() => run("attach-host", { host: "not a hostname" }));
  assert.equal(run("attach-host", { host }).status, "pending");
  assert.throws(
    () => network("admin", db, "nd-prod").run("attach-host", { host }),
    { code: 409 },
  );
  assert.throws(
    () => run("verify-host", { host, stage: "Certificate ready" }),
    { code: 409 },
  );
  assert.throws(() => run("primary-host", { host }), { code: 409 });
  for (const stage of ["Proof matched", "DNS propagated", "Certificate ready"])
    run("verify-host", { host, stage });
  assert.equal(run("primary-host", { host }).facts.Primary, host);
  assert.equal(
    find("domains").sections[0].rows.find((r) => r.id === host).status,
    "Primary",
  );
  assert.throws(() => run("detach-host", { host, confirm: host }), {
    code: 409,
  });
  run("primary-host", { host: "nd-dev.example.test" });
  run("detach-host", { host, confirm: host });
  assert.ok(!find("domains").sections[0].rows.some((r) => r.id === host));
  assert.throws(() => network("viewer").run("attach-host"), { code: 403 });
});
test("DNS import and verification hold on managed conflicts, unsigned destinations and incomplete delegation", () => {
  const { run, find } = network();
  assert.throws(
    () =>
      run("zone-record", {
        name: "app",
        type: "CNAME",
        value: "mine.example.test",
      }),
    { code: 409 },
  );
  assert.throws(() => run("zone-record", { name: "@", type: "NS" }));
  assert.throws(() => run("zone-record", { type: "A", value: "888.1.2.3" }));
  assert.throws(() => run("zone-import", { records: "broken line" }));
  assert.throws(() => run("zone-preflight"), { code: 409 });
  run("zone-import", {
    records:
      '@ 3600 MX 10 mail.example.test.\n@ 300 TXT "verification=fixture"',
  });
  assert.throws(() => run("zone-preflight", { signing: "Unsupported" }), {
    code: 409,
  });
  assert.throws(() => run("zone-preflight", { signing: "Unknown" }), {
    code: 409,
  });
  run("zone-preflight");
  assert.throws(() => run("zone-retire", { confirm: "example.test" }), {
    code: 409,
  });
  assert.equal(run("zone-observe", { resolution: "Mixed" }).status, "pending");
  assert.equal(
    run("zone-observe", { resolution: "Validation failure" }).status,
    "pending",
  );
  assert.equal(
    run("zone-observe", { resolution: "Destination only" }).status,
    "verified",
  );
  assert.throws(() => run("zone-retire", { confirm: "example.test" }), {
    code: 409,
  });
  run("zone-observe", { resolution: "TTL elapsed" });
  assert.equal(
    run("zone-retire", { confirm: "example.test" }).status,
    "verified",
  );
  assert.equal(find("dns").sections[0].rows.length, 4);
});
test("stale DNS review is invalidated and old delegation can be restored", () => {
  const { run } = network();
  run("zone-import");
  run("zone-preflight");
  run("zone-record", { name: "notes", value: "doc" });
  assert.throws(() => run("zone-observe"), { code: 409 });
  run("zone-preflight");
  run("zone-observe", { resolution: "Mixed" });
  assert.equal(run("zone-rollback").facts.Authority, "Original");
  assert.throws(() => run("zone-retire", { confirm: "example.test" }), {
    code: 409,
  });
});
test("enrollment, price review, renewal and DNS are independent", () => {
  const { run, find } = network();
  assert.throws(() => run("zone-enroll", { domain: "third.sub.example.test" }));
  run("zone-enroll", { domain: "partners.test" });
  assert.equal(find("domains").sections[0].rows.length, 1);
  assert.equal(
    run("zone-enrollment", { observation: "Expired" }).facts.State,
    "Expired",
  );
  assert.throws(() => run("zone-enrollment", { observation: "Delegated" }), {
    code: 409,
  });
  run("zone-enrollment", { observation: "Restart" });
  run("zone-enrollment", { observation: "Delegated" });
  assert.equal(run("registration-quote").status, "inspected");
  assert.throws(() => run("register-domain", { confirm: false }));
  run("register-domain", { confirm: true });
  assert.equal(
    run("domain-renew", { billing: "Declined" }).facts.State,
    "Payment failed",
  );
  run("domain-renew", { billing: "Approved" });
  assert.equal(find("registration").sections[0].rows[0].status, "Registered");
  assert.throws(
    () => network("operator").run("register-domain", { confirm: true }),
    { code: 403 },
  );
});
test("cache, response and firewall settings retain distinct configured and effective behavior", () => {
  const { run } = network();
  assert.equal(
    run("edge-cache", { bypass: true, automatic: true }).facts[
      "Purge on deploy"
    ],
    "Saved · bypassed",
  );
  run("edge-cache", { bypass: false });
  assert.equal(
    run("edge-request", { request: "Static asset" }).facts.Cache,
    "Hit",
  );
  for (const request of ["Authenticated", "Sets cookie", "Expired", "No store"])
    assert.notEqual(run("edge-request", { request }).facts.Cache, "Hit");
  assert.throws(() =>
    run("edge-response", { preload: true, subdomains: false }),
  );
  assert.equal(run("edge-response", { markdown: true }).status, "verified");
  assert.equal(
    run("edge-request", { request: "Markdown" }).facts.Type,
    "text/markdown",
  );
  run("edge-firewall", { blocked: "/restricted", limit: 5 });
  assert.equal(
    run("edge-request", { path: "/restricted" }).facts.Decision,
    "Blocked",
  );
  assert.equal(
    run("edge-request", { requests: 6 }).facts.Decision,
    "Rate limited",
  );
  assert.throws(() => run("edge-purge", { path: "*" }));
  assert.equal(run("edge-purge").status, "pending");
  assert.equal(run("edge-freshness").status, "verified");
});
test("private routes require deployment, intended source and separate external acceptance", () => {
  const { run } = network();
  assert.throws(() => run("private-plan", { entitled: false }), { code: 403 });
  assert.throws(() => run("private-plan", { region: "us-east1" }), {
    code: 409,
  });
  run("private-plan", { source: "nd-dev" });
  assert.throws(() => run("private-probe"), { code: 409 });
  run("private-deploy");
  assert.equal(
    run("private-probe", { source: "nd-dev" }).facts.Result,
    "Reachable",
  );
  assert.equal(
    run("private-probe", { source: "nd-prod" }).facts.Result,
    "Denied",
  );
  for (const method of [
    "VPC peering",
    "Service attachment",
    "Published resource",
  ]) {
    run("external-request", { method });
    assert.throws(() => run("external-progress", { stage: "Verify route" }), {
      code: 409,
    });
    run("external-progress", { stage: "Accept" });
    run("external-progress", { stage: "Verify route" });
    assert.equal(
      run("external-progress", { stage: "Probe workload" }).facts.State,
      "Active",
    );
    run("external-progress", { stage: "Expire" });
    assert.throws(() => run("external-progress", { stage: "Probe workload" }), {
      code: 409,
    });
  }
  assert.equal(run("egress-compare", { model: "Unknown" }).status, "unknown");
  assert.equal(run("egress-compare").facts.Missing, "192.0.2.31");
  assert.equal(
    run("egress-compare", { allowlist: "192.0.2.31, 192.0.2.30" }).facts.Probe,
    "Reachable",
  );
});
