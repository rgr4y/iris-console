import { reconcileAttachments } from "./common.js";
import test from "node:test";
import assert from "node:assert/strict";
import { context, sample, world } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { views } from "./index.js";

const get = (ctx, view) => views(ctx).find(({ id }) => id === view);
function run(ctx, id, overrides = {}) {
  const action = views(ctx)
    .flatMap(({ actions }) => actions)
    .find((item) => item.id === id);
  assert.ok(action.roles.includes(ctx.role), id);
  const values = {
    ...Object.fromEntries(action.fields.map(({ key, value }) => [key, value])),
    ...overrides,
  };
  for (const field of action.fields)
    if (
      field.when &&
      values[field.when.key] !== field.when.value &&
      !(field.key in overrides)
    )
      delete values[field.key];
  return action.run(validate(action.fields, values));
}
test("webhook replay has distinct attempts, deduplicates accepted events and requires receiver key sync after rotation", () => {
  const ctx = sample();
  const deploy = run(ctx, "send-fixture-deploy-webhook");
  assert.equal(deploy.status, "verified");
  const duplicate = run(ctx, "retry-fixture-deploy-webhook", {
    attempt: deploy.facts.Attempt,
  });
  assert.equal(duplicate.facts.Event, deploy.facts.Event);
  assert.notEqual(duplicate.facts.Attempt, deploy.facts.Attempt);
  assert.match(duplicate.facts.Receipt, /Duplicate/);
  run(ctx, "rotate-fixture-webhook-signing");
  assert.equal(run(ctx, "ping-fixture-deploy-webhook").status, "failed");
  assert.equal(
    run(ctx, "verify-fixture-webhook-generation", { generation: 1 }).status,
    "failed",
  );
  assert.equal(run(ctx, "sync-fixture-webhook-receiver").status, "verified");
  assert.equal(run(ctx, "ping-fixture-deploy-webhook").status, "inspected");
});

const applyDeployment = (ctx) => {
  ctx.state.applied = [...ctx.state.pending];
  ctx.state.pending = [];
  ctx.scope.revision += "-deployed";
  reconcileAttachments(ctx);
};
test("MCP read-only policy downgrades without restoring write and evaluates member and token ceilings separately", () => {
  const ctx = sample();
  const decision = (values) =>
    run(ctx, "test-fixture-api-mcp", values).facts.Reason;
  assert.equal(decision({ operation: "Write" }), "Allowed");
  run(ctx, "set-fixture-mcp-policy", { policy: "Read-only enforcement" });
  assert.equal(
    decision({ operation: "Write" }),
    "Organization policy denies agent writes",
  );
  assert.equal(decision({ operation: "Read" }), "Allowed");
  assert.throws(
    () => run(ctx, "authorize-fixture-mcp", { mode: "Read and write" }),
    { code: 400 },
  );
  run(ctx, "set-fixture-mcp-policy", { policy: "Writable with approval" });
  assert.equal(
    decision({ operation: "Write" }),
    "This client authorization is read only",
  );
  run(ctx, "authorize-fixture-mcp", {
    principal: "viewer",
    mode: "Read and write",
  });
  assert.equal(
    decision({ principal: "viewer", operation: "Write" }),
    "Underlying member cannot write",
  );
  run(ctx, "revoke-fixture-mcp", { principal: "viewer" });
  assert.equal(
    decision({ principal: "viewer" }),
    "Client revoked or not authorized",
  );
  assert.throws(
    () =>
      run(ctx, "authorize-fixture-mcp", {
        principal: "viewer",
        scope: "nd-prod",
      }),
    { code: 403 },
  );
  assert.throws(
    () =>
      run(ctx, "issue-fixture-api-token", {
        principal: "viewer",
        scope: "nd-prod",
      }),
    { code: 403 },
  );
  const token = run(ctx, "issue-fixture-api-token").facts.Token;
  assert.equal(decision({ protocol: "API token", token }), "Allowed");
  assert.equal(
    decision({ protocol: "API token", token, clock: "After expiry" }),
    "API token expired",
  );
  assert.equal(
    decision({ protocol: "API token", token, scope: "nd-prod" }),
    "Client scope does not include this environment",
  );
  run(ctx, "revoke-fixture-api-token", { token });
  assert.equal(
    decision({ protocol: "API token", token }),
    "Client revoked or not authorized",
  );
});

test("organization and user provider authorization restrict repository visibility and survive connection changes safely", () => {
  const db = world();
  const admin = context(db, "admin", "nd-dev");
  const operator = context(db, "operator", "nd-dev");
  const acme = context(db, "admin", "ac-dev");
  const repositories = (ctx) =>
    get(ctx, "source-provider-access").sections[0].rows.map(({ id }) => id);
  assert.throws(
    () =>
      run(admin, "connect-fixture-integration", {
        provider: "Self-hosted Git",
      }),
    { code: 409 },
  );
  assert.equal(
    run(admin, "connect-fixture-integration", {
      provider: "Self-hosted Git",
      enterprisePrerequisites: true,
      approval: "Provider unavailable",
    }).status,
    "unknown",
  );
  run(admin, "connect-fixture-integration", {
    provider: "Self-hosted Git",
    enterprisePrerequisites: true,
  });
  assert.deepEqual(repositories(operator), []);
  run(operator, "authorize-fixture-source-user", {
    provider: "Self-hosted Git",
  });
  assert.deepEqual(repositories(operator), ["platform/sandbox"]);
  run(admin, "authorize-fixture-source-user", { provider: "Self-hosted Git" });
  assert.deepEqual(repositories(admin), [
    "platform/sandbox",
    "platform/restricted",
  ]);
  assert.deepEqual(repositories(acme), []);
  assert.throws(
    () =>
      run(operator, "review-fixture-provisioning", {
        resource: "Private connector",
        plan: "Preview",
      }),
    { code: 409 },
  );
  const trial = run(operator, "review-fixture-provisioning", {
    resource: "Private connector",
    plan: "Enterprise",
  }).facts.Trial;
  assert.equal(
    run(operator, "remove-fixture-provisioning", { trial }).status,
    "verified",
  );
  run(admin, "connect-fixture-integration", {
    provider: "Self-hosted Git",
    operation: "Reauthorize",
    enterprisePrerequisites: true,
  });
  assert.deepEqual(repositories(operator), []);
});

test("sender DNS and deployment receipts preserve credential precedence and shared consumers", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  run(dev, "connect-fixture-mail-provider", { connection: "Connected" });
  run(dev, "register-fixture-sender-domain");
  assert.throws(() => run(dev, "stage-fixture-email-sender"), { code: 409 });
  assert.equal(
    run(dev, "verify-fixture-sender-dns", {
      record: "DKIM",
      response: "Missing",
    }).status,
    "pending",
  );
  for (const record of ["DKIM", "SPF", "Return path"])
    run(dev, "verify-fixture-sender-dns", { record });
  const first = run(dev, "stage-fixture-email-sender");
  const key = first.facts["Staged key"];
  assert.equal(first.facts["Effective key"], "None");
  assert.throws(() => run(dev, "test-fixture-email-delivery"), { code: 409 });
  applyDeployment(dev);
  assert.equal(run(dev, "test-fixture-email-delivery").status, "verified");
  run(prod, "stage-fixture-email-sender", { key });
  applyDeployment(prod);
  run(dev, "set-fixture-email-variable-override", {
    identity: "external-fixture-key",
  });
  assert.equal(
    run(dev, "test-fixture-email-delivery").facts.Response,
    "Rejected manual key",
  );
  run(dev, "stage-fixture-email-detach");
  applyDeployment(dev);
  assert.equal(run(prod, "test-fixture-email-delivery").status, "verified");
  assert.match(get(prod, "transactional-email").facts.Consumers, /^nd-prod$/);
  run(dev, "connect-fixture-mail-provider", { connection: "Disconnected" });
  assert.throws(() => run(prod, "test-fixture-email-delivery"), { code: 409 });
});

test("gateway credit exhaustion affects every key and a verified top-up restores deployed consumers", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  assert.throws(() => run(dev, "stage-fixture-gateway-key"), { code: 403 });
  run(dev, "set-fixture-gateway-entitlement", { entitlement: "Enabled" });
  const first = run(dev, "stage-fixture-gateway-key").facts["Staged key"];
  run(prod, "stage-fixture-gateway-key");
  assert.throws(() => run(dev, "execute-fixture-gateway-request"), {
    code: 409,
  });
  applyDeployment(dev);
  applyDeployment(prod);
  for (let i = 0; i < 6; i++)
    assert.equal(
      run(dev, "execute-fixture-gateway-request").facts.Response,
      "200",
    );
  assert.equal(
    run(dev, "execute-fixture-gateway-request").facts.Response,
    "402",
  );
  assert.equal(
    run(prod, "execute-fixture-gateway-request").facts.Response,
    "402",
  );
  assert.equal(
    run(dev, "top-up-fixture-gateway", {
      amount: "12",
      payment: "Payment failed",
    }).facts["Organization credits"],
    "0",
  );
  assert.equal(
    run(prod, "top-up-fixture-gateway", { amount: "12" }).status,
    "verified",
  );
  assert.equal(
    run(prod, "execute-fixture-gateway-request").facts.Response,
    "200",
  );
  assert.throws(() => run(dev, "revoke-fixture-gateway-key", { key: first }), {
    code: 409,
  });
  run(dev, "stage-fixture-gateway-detach");
  applyDeployment(dev);
  get(dev, "model-gateway");
  assert.equal(
    run(prod, "revoke-fixture-gateway-key", { key: first }).status,
    "verified",
  );
  assert.equal(
    run(prod, "execute-fixture-gateway-request").facts.Response,
    "200",
  );
});

test("restricted integration snapshots omit production credentials, consumers, receipts, and webhook identifiers", () => {
  const db = world();
  const prod = context(db, "admin", "nd-prod");
  const viewer = context(db, "viewer", "nd-dev");
  const dev = context(db, "admin", "nd-dev");
  run(prod, "connect-fixture-mail-provider", { connection: "Connected" });
  run(prod, "register-fixture-sender-domain", {
    domain: "updates.example.invalid",
  });
  for (const record of ["SPF", "DKIM", "Return path"])
    run(prod, "verify-fixture-sender-dns", {
      domain: "updates.example.invalid",
      record,
    });
  const sender = run(prod, "stage-fixture-email-sender", {
    domain: "updates.example.invalid",
  }).facts["Staged key"];
  run(prod, "set-fixture-gateway-entitlement", { entitlement: "Enabled" });
  const gateway = run(prod, "stage-fixture-gateway-key").facts["Staged key"];
  applyDeployment(prod);
  const receipt = run(prod, "test-fixture-email-delivery").facts.Receipt;
  const hook = run(prod, "send-fixture-deploy-webhook").facts.Event;
  run(prod, "execute-fixture-gateway-request");
  run(prod, "top-up-fixture-gateway", { payment: "Payment failed" });
  const viewerGateway = get(viewer, "model-gateway");
  for (const metadata of [
    "Organization credits",
    "Payment state",
    "Automatic top-up",
  ])
    assert.equal(Object.hasOwn(viewerGateway.facts, metadata), false, metadata);

  const restrictedOperator = {
    ...context(db, "operator", "nd-dev"),
    scopes: viewer.scopes,
  };
  const operation = (ctx, view, id) =>
    get(ctx, view).actions.find((action) => action.id === id);
  assert.deepEqual(
    operation(
      restrictedOperator,
      "model-gateway",
      "stage-fixture-gateway-key",
    ).fields[0].options.map(({ value }) => value),
    ["new"],
  );
  assert.deepEqual(
    operation(
      restrictedOperator,
      "transactional-email",
      "stage-fixture-email-sender",
    )
      .fields.find(({ key }) => key === "key")
      .options.map(({ value }) => value),
    ["new"],
  );
  assert.throws(
    () =>
      run(restrictedOperator, "stage-fixture-gateway-key", { key: gateway }),
    { code: 400 },
  );
  const email = get(viewer, "transactional-email");
  assert.equal(
    email.sections.find((section) => section.title === "Key metadata").rows
      .length,
    0,
  );
  const serialized = JSON.stringify(
    views(viewer)
      .filter((view) =>
        (view.roles ?? ["admin", "operator", "viewer"]).includes(viewer.role),
      )
      .map((view) => ({
        ...view,
        actions: view.actions.filter((action) =>
          action.roles.includes(viewer.role),
        ),
      })),
  );
  for (const value of [
    "nd-prod",
    sender,
    gateway,
    receipt,
    hook,
    "updates.example.invalid",
  ])
    assert.equal(serialized.includes(value), false, value);
  assert.equal(
    run(viewer, "inspect-fixture-email-route").facts["Effective key"],
    "None",
  );

  run(dev, "stage-fixture-email-sender", {
    domain: "updates.example.invalid",
    key: sender,
  });
  applyDeployment(dev);
  const shared = get(viewer, "transactional-email").sections.find(
    (section) => section.title === "Key metadata",
  ).rows;
  assert.deepEqual(
    shared.map(({ cells }) => [cells.Key, cells.Consumers]),
    [[sender, "nd-dev"]],
  );
  assert.equal(
    run(viewer, "inspect-fixture-email-route").facts.Consumers,
    "nd-dev",
  );
});

test("sender names follow Acme and newly created applications without changing another environment's sender", () => {
  const db = world();
  const base = db.scopes.find(({ id }) => id === "nd-dev");
  db.scopes.push({ ...base, id: "billing-test", app: "Billing Portal" });
  const notary = context(db, "admin", "nd-dev");
  const acme = context(db, "admin", "ac-dev");
  const billing = context(db, "admin", "billing-test");
  const options = (ctx) =>
    get(ctx, "transactional-email")
      .actions.find(({ id }) => id === "stage-fixture-email-sender")
      .fields.find(({ key }) => key === "name");
  assert.equal(options(notary).value, "NotaryDash notifications");
  assert.equal(options(acme).value, "Acme Portal notifications");
  assert.equal(options(billing).value, "Billing Portal notifications");
  assert.ok(
    !options(acme).options.some(({ value }) => value.includes("NotaryDash")),
  );
  for (const ctx of [notary, acme]) {
    run(ctx, "connect-fixture-mail-provider", { connection: "Connected" });
    run(ctx, "register-fixture-sender-domain");
    for (const record of ["SPF", "DKIM", "Return path"])
      run(ctx, "verify-fixture-sender-dns", { record });
    run(ctx, "stage-fixture-email-sender");
    applyDeployment(ctx);
  }
  run(billing, "stage-fixture-email-sender");
  applyDeployment(billing);
  assert.equal(
    run(billing, "test-fixture-email-delivery").facts["Sender name"],
    "Billing Portal notifications",
  );
  assert.equal(
    run(notary, "inspect-fixture-email-route").facts["Sender name"],
    "NotaryDash notifications",
  );
  assert.equal(
    run(acme, "inspect-fixture-email-route").facts["Sender name"],
    "Acme Portal notifications",
  );
  assert.throws(
    () =>
      run(acme, "stage-fixture-email-sender", {
        name: "NotaryDash notifications",
      }),
    { code: 400 },
  );
});

import { createLab } from "../../server/lab/engine.js";
const url = (p, q = {}) =>
  new URL("http://lab.test/api/lab" + p + "?" + new URLSearchParams(q));
function scenario() {
  const lab = createLab();
  const get = (scope = "nd-dev", role = "admin") =>
    lab("GET", url("", { role, scope }));
  const view = (id, scope, role) =>
    get(scope, role).views.find((x) => x.id === id);
  const act = (action, overrides = {}, scope = "nd-dev", role = "admin") => {
    const s = get(scope, role),
      op = s.views.flatMap((x) => x.actions).find((x) => x.id === action);
    assert.ok(op, action);
    const values = Object.fromEntries(
      op.fields.map((f) => [f.key, overrides[f.key] ?? f.value]),
    );
    for (const f of op.fields)
      if (f.when && values[f.when.key] !== f.when.value) delete values[f.key];
    const version = String(s.version);
    const { id } = lab(
      "POST",
      url("/review"),
      { role, scope, action, values },
      version,
    );
    return lab("POST", url("/apply"), { role, scope, id }, version);
  };
  const stage = (name) => act("new-stage", { name }).links[0].scope;
  const retire = (id) => act("remove-stage", { target: id, confirmation: id });
  const stop = (id) => act("runtime-environment-lifecycle", {}, id);
  const deploy = (id, outcome) =>
    act("start-deployment", outcome ? { outcome } : {}, id);
  return { act, view, get, stage, retire, stop, deploy };
}

test("in-flight releases apply captured mail and gateway bindings while later edits remain pending", () => {
  {
    const { act, view, deploy } = scenario();
    act("connect-fixture-mail-provider", { connection: "Connected" });
    act("register-fixture-sender-domain");
    for (const record of ["DKIM", "SPF", "Return path"])
      act("verify-fixture-sender-dns", { record });
    const a = act("stage-fixture-email-sender", { sender: "notices" }).facts;
    deploy("nd-dev", "queued");
    const b = act("stage-fixture-email-sender", { sender: "support" }).facts;
    assert.notEqual(a["Staged key"], b["Staged key"]);
    act("reconcile-deployment");
    const mail = view("transactional-email").facts;

    assert.equal(mail["Effective key"], a["Staged key"]);
    assert.equal(mail["Staged key"], b["Staged key"]);
    assert.equal(act("test-fixture-email-delivery").status, "verified");
    deploy();
    assert.equal(
      view("transactional-email").facts["Effective key"],
      b["Staged key"],
    );
  }
  {
    const { act, view, deploy } = scenario();
    act("set-fixture-gateway-entitlement", { entitlement: "Enabled" });
    const a = act("stage-fixture-gateway-key").facts["Staged key"];
    deploy("nd-dev", "queued");
    const b = act("stage-fixture-gateway-key").facts["Staged key"];
    assert.notEqual(a, b);
    act("reconcile-deployment");
    const gate = view("model-gateway").facts;

    assert.equal(gate["Effective key"], a);
    assert.equal(gate["Staged key"], b);
    assert.equal(act("execute-fixture-gateway-request").facts.Response, "200");
    deploy();
    assert.equal(view("model-gateway").facts["Effective key"], b);
  }
});

test("in-flight gateway keys stay protected until cancellation or failure", () => {
  for (const end of ["cancel", "failed"]) {
    const { act, deploy } = scenario();
    act("set-fixture-gateway-entitlement", { entitlement: "Enabled" });
    const a = act("stage-fixture-gateway-key").facts["Staged key"];
    deploy("nd-dev", "queued");
    act("stage-fixture-gateway-key");
    assert.throws(() => act("revoke-fixture-gateway-key", { key: a }), {
      code: 409,
    });
    if (end === "cancel") act("cancel-deployment");
    else act("reconcile-deployment", { outcome: "failed" });
    assert.equal(
      act("revoke-fixture-gateway-key", { key: a }).status,
      "verified",
    );
  }
});
