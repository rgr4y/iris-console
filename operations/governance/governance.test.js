import test from "node:test";
import assert from "node:assert/strict";
import { context, world, sample, authorized } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { views } from "./index.js";
import { resolveMember, memberOptions } from "./permissions.js";

const page = (c, id) => views(c).find((v) => v.id === id);
function op(c, id, options = {}) {
  const act = views(c)
    .flatMap((v) => v.actions)
    .find((a) => a.id === id);
  assert.ok(act, id);
  assert.ok(act.roles.includes(c.role), id + " available to " + c.role);
  assert.equal(act.disabled, undefined, id + " enabled");
  const values = Object.fromEntries(
    act.fields.map((f) => [f.key, options[f.key] ?? f.value]),
  );
  for (const f of act.fields)
    if (f.when && values[f.when.key] !== f.when.value) delete values[f.key];
  return act.run(validate(act.fields, values));
}
test("invitation, explicit deny, IAM ceiling, role edits, assignment lock, scoped access and offboarding", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  assert.throws(() => op(c, "invite-member", { email: "bad" }));
  op(c, "define-role", {
    name: "Release inspector",
    logs: true,
    release: true,
    rollback: true,
  });
  op(c, "invite-member", { role: "Release inspector", ceiling: "Read only" });
  assert.equal(memberOptions(db, "admin").length, 0);
  assert.throws(() => op(c, "invite-member"));
  op(c, "respond-invitation");
  const [{ value: id }] = memberOptions(db, "admin");
  assert.equal(memberOptions(db, "viewer").length, 0);
  assert.throws(() => op(c, "delete-role"), { code: 409 });
  assert.equal(resolveMember(db, id).rights.includes("rollback"), false);
  assert.ok(resolveMember(db, id).rights.includes("logs"));
  op(c, "member-exception", { capability: "logs", decision: "Deny" });
  assert.ok(!resolveMember(db, id).rights.includes("logs"));
  assert.throws(
    () => op(c, "member-exception", { capability: "scale", decision: "Allow" }),
    { code: 403 },
  );
  assert.deepEqual(
    authorized(db, id).map((s) => s.id),
    ["nd-dev"],
  );
  assert.throws(() => context(db, id, "nd-prod"), { code: 403 });
  assert.throws(() => context(db, id, "ac-dev"), { code: 403 });
  op(c, "revise-member", { reach: "Application" });
  assert.deepEqual(
    authorized(db, id).map((s) => s.id),
    ["nd-dev", "nd-prod"],
  );
  op(c, "remove-member");
  assert.throws(() => context(db, id, "nd-dev"), { code: 403 });
  op(c, "delete-role");
});
test("SSO requires verification, provisions only once, respects IdP removal and independent membership revocation", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  assert.throws(() => op(c, "enable-sso"));
  op(c, "prove-domain", { proof: "Missing" });
  assert.equal(page(c, "identity").facts.Domain, "Unverified");
  op(c, "prove-domain");
  op(c, "enable-sso");
  assert.throws(
    () => op(c, "simulate-sso", { email: "external@elsewhere.test" }),
    { code: 403 },
  );
  assert.throws(() => op(c, "simulate-sso", { assertion: "Expired" }), {
    code: 403,
  });
  assert.equal(op(c, "simulate-sso").title, "Member provisioned");
  const id = memberOptions(db, "admin")[0].value;
  assert.equal(
    op(c, "simulate-sso", { source: "Work email" }).title,
    "Returning member",
  );
  assert.equal(memberOptions(db, "admin").length, 1);
  op(c, "revoke-idp");
  assert.throws(() => op(c, "simulate-sso"), { code: 403 });
  assert.ok(context(db, id, "nd-dev"));
  op(c, "remove-member");
  assert.throws(() => context(db, id, "nd-dev"), { code: 403 });
  assert.throws(() => op(c, "disconnect-sso"), { code: 409 });
  op(c, "verify-recovery");
  op(c, "disconnect-sso");
  assert.throws(() => op(c, "simulate-sso"));
});
test("support grant is resource-specific and expires or can be revoked", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  op(c, "support-request");
  op(c, "support-decision");
  assert.equal(op(c, "support-probe").facts.Access, "Allowed");
  assert.equal(
    op(context(db, "admin", "nd-prod"), "support-probe").facts.Access,
    "Denied",
  );
  assert.equal(
    op(c, "support-probe", { time: "After expiry" }).facts.Access,
    "Denied",
  );
  op(c, "support-revoke");
  assert.equal(op(c, "support-probe").facts.Access, "Denied");
});
test("account changes require confirmation and a client revocation invalidates all grants for that client only", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  op(c, "account-edit", { email: "next@company.test", attribution: "Profile" });
  assert.match(page(c, "profile").facts["Pending email"], /next@/);
  op(c, "verify-email", { check: "Expired" });
  assert.notEqual(page(c, "profile").facts.Email, "next@company.test");
  op(c, "verify-email");
  assert.equal(
    page(context(db, "admin", "ac-dev"), "profile").facts.Email,
    "next@company.test",
  );
  assert.notEqual(
    page(context(db, "viewer", "nd-dev"), "profile").facts.Email,
    "next@company.test",
  );
  op(c, "client-grant", { access: "Read only" });
  op(c, "client-revoke");
  const clients = page(context(db, "admin", "ac-dev"), "clients").sections[0]
    .rows;
  assert.equal(clients.filter((r) => r.status === "Revoked").length, 1);
  assert.throws(() => op(c, "client-grant", { client: "cli" }), { code: 409 });
});
test("secret metadata remains write-only, usage requires deployment and rotation affects only linked consumers", () => {
  const db = world(),
    c = context(db, "admin", "nd-dev");
  op(c, "secret-create");
  assert.throws(() => op(c, "secret-create"), { code: 409 });
  op(c, "secret-link");
  assert.throws(() => op(c, "secret-link"), { code: 409 });
  assert.equal(
    page(c, "shared-secrets").sections[0].rows[0].details.bindings[0].active,
    null,
  );
  c.state.applied.push(...c.state.pending.splice(0));
  assert.equal(
    page(c, "shared-secrets").sections[0].rows[0].details.bindings[0].active,
    1,
  );
  op(c, "secret-rotate");
  assert.equal(c.state.pending.length, 1);
  const prod = context(db, "admin", "nd-prod");
  assert.equal(prod.state.pending.length, 0);
  op(prod, "secret-link");
  op(c, "secret-rotate");
  assert.equal(prod.state.pending.length, 1);
  assert.equal(c.state.pending.length, 1);
  assert.ok(!JSON.stringify(page(c, "shared-secrets")).includes("private_key"));
  assert.equal(
    page(context(db, "admin", "ac-dev"), "shared-secrets").sections[0].rows
      .length,
    0,
  );
});
test("private non-production routes and workload trust deny the wrong subject", () => {
  const c = sample();
  op(c, "set-private-gate");
  assert.equal(
    op(c, "test-private-gate", { principal: "Anonymous" }).facts.Access,
    "Denied",
  );
  assert.equal(
    op(c, "test-private-gate", { principal: "Health probe" }).facts.Access,
    "Allowed",
  );
  op(c, "bind-runtime-identity");
  assert.equal(op(c, "probe-runtime-identity").facts.Access, "Allowed");
  assert.equal(
    op(c, "probe-runtime-identity", { subject: "Other environment" }).facts
      .Access,
    "Denied",
  );
  assert.throws(() => op(sample("admin", "nd-prod"), "set-private-gate"));
});
test("billing filters preserve historical alerts independently of delayed estimates and credits", () => {
  const db = world(),
    c = context(db, "finance", "nd-dev");
  const event = page(c, "usage").sections[0].rows[0].details;
  op(c, "billing-threshold", { limit: 20 });
  op(c, "usage-filter", { feed: "Delayed", resource: "Caches" });
  assert.match(page(c, "usage").facts.Freshness, /Delayed/);
  assert.deepEqual(page(c, "usage").sections[0].rows[0].details, event);
  assert.match(page(c, "usage").facts.Credits, /synced/i);
  op(c, "usage-filter", { feed: "Cleared" });
  assert.equal(page(c, "usage").facts.Estimate, "Unavailable");
  const a = context(db, "admin", "nd-dev");
  assert.notEqual(page(a, "usage").facts.Estimate, "Unavailable");
  assert.ok(!page(c, "usage").roles.includes("viewer"));
});
test("alerts, caps, eligibility, persistent charges and recovery are separate", () => {
  const c = sample("finance");
  op(c, "billing-threshold", { limit: 1 });
  assert.equal(op(c, "evaluate-limit").facts.Enforcement, "Alerts only");
  assert.throws(() =>
    op(c, "billing-threshold", {
      response: "Service cap",
      eligibility: "Ineligible",
    }),
  );
  op(c, "billing-threshold", { response: "Service cap", limit: 2 });
  assert.equal(op(c, "evaluate-limit", { feed: "Delayed" }).status, "unknown");
  assert.equal(op(c, "evaluate-limit").facts.Enforcement, "Enforced");
  assert.match(page(c, "limits").facts["Continuing costs"], /storage/i);
  op(c, "recover-limit");
  assert.match(page(c, "limits").facts.Enforcement, /Lifted/);
  assert.equal(
    op(c, "evaluate-limit").facts.Enforcement,
    "Lifted for this period",
  );
  op(c, "recover-limit", { step: "Next period" });
  assert.equal(page(c, "limits").facts.Enforcement, "Period reset");
});
test("forecast and plan previews are transparent and never mutate invoice history", () => {
  const c = sample("finance");
  const before = JSON.stringify(page(c, "invoices").sections);
  assert.throws(() => op(c, "preview-subscription", { discount: "INVALID" }));
  const plan = op(c, "preview-subscription", { discount: "PILOT10" });
  assert.ok(plan.facts["Due today"]);
  const forecast = op(c, "estimate-month", { scenario: "Custom", hours: 120 });
  assert.ok(forecast.facts.Forecast.includes("$"));
  assert.equal(JSON.stringify(page(c, "invoices").sections), before);
});
