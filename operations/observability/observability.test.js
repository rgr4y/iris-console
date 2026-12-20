import { nextCron } from "./cron.js";
import test from "node:test";
import assert from "node:assert/strict";
import { context, sample, world } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { views } from "./index.js";
import { views as deliveryViews } from "../delivery/index.js";

const get = (ctx, id) => views(ctx).find((view) => view.id === id);
function run(ctx, id, values = {}, catalog = views) {
  const operation = catalog(ctx)
    .flatMap(({ actions }) => actions)
    .find((action) => action.id === id);
  assert.ok(operation.roles.includes(ctx.role));
  const fields = {
    ...Object.fromEntries(
      operation.fields.map(({ key, value }) => [key, value]),
    ),
    ...values,
  };
  for (const field of operation.fields) {
    if (
      field.when &&
      fields[field.when.key] !== field.when.value &&
      !(field.key in values)
    )
      delete fields[field.key];
  }
  return operation.run(validate(operation.fields, fields));
}
const rows = (view, title) =>
  view.sections.find((section) => section.title === title).rows;

test("request logs retain exact service, route evidence and status without crossing environments", () => {
  const dev = sample("viewer", "nd-dev");
  const prod = sample("admin", "nd-prod");
  const requestRows = rows(get(dev, "requests"), "Paths");
  const invoice = requestRows.find(
    (row) => row.cells.Path === "/invoices/{id}",
  );
  const exact = invoice.links.find(
    (link) => link.label === "Open request logs",
  );
  assert.equal(exact.view, "logs");
  const outcome = run(dev, exact.action, exact.values);
  assert.equal(outcome.facts.Resource, dev.scope.resource);
  assert.equal(outcome.facts.Route, "/invoices/{id}");
  assert.equal(outcome.facts["Response class"], "5XX");
  const entries = rows(outcome, "Matching entries");
  assert.equal(entries.length, 2);
  assert.ok(entries.every((entry) => entry.details.route === "/invoices/{id}"));
  assert.ok(entries.some((entry) => entry.details.revision === null));
  assert.notEqual(
    run(prod, exact.action, exact.values).facts.Environment,
    outcome.facts.Environment,
  );
  console.log(
    "Verified scoped request-log handoff and uncertain revision provenance",
  );
});

test("log outage states are distinct and recovery preserves supported identities", () => {
  const ctx = sample();
  for (const [source, status] of [
    ["denied", "failed"],
    ["delayed", "unknown"],
    ["failed", "failed"],
  ]) {
    const response = run(ctx, "query-logs", { sourceState: source });
    assert.equal(response.status, status);
    assert.equal(rows(response, "Matching entries").length, 0);
  }
  const empty = run(ctx, "query-logs", { search: "absent example text" });
  assert.equal(empty.status, "inspected");
  assert.equal(rows(empty, "Matching entries").length, 0);
  const stream = run(ctx, "inspect-log-stream");
  assert.match(stream.detail, /suppression/i);
  const recovered = rows(stream, "Recovered entries");
  assert.equal(
    new Set(recovered.map((entry) => entry.id)).size,
    recovered.length,
  );
  assert.ok(
    recovered.filter((entry) => entry.details.providerId === null).length > 1,
  );
  assert.deepEqual(
    recovered.map((entry) => entry.cells.Time),
    recovered
      .map((entry) => entry.cells.Time)
      .toSorted()
      .reverse(),
  );
  console.log(
    "Checked denied, delayed, failed, empty and overlapping stream recovery states",
  );
});

test("issues close after a new serving deployment, recur by fingerprint, and preserve merge history", () => {
  const ctx = sample();
  const issueState = (id) =>
    rows(get(ctx, "issues"), "Issue groups").find((entry) => entry.id === id)
      ?.status;
  assert.equal(
    run(ctx, "change-issue-state", { status: "Pending deploy" }).status,
    "verified",
  );
  const { deployed, revision } = ctx.scope;
  run(ctx, "rollback-traffic", { compatible: true }, deliveryViews);
  assert.notEqual(ctx.scope.revision, revision);
  assert.equal(ctx.scope.deployed, deployed);
  assert.equal(issueState("invoice-timeout"), "Pending deploy");
  run(ctx, "start-deployment", { outcome: "build-failure" }, deliveryViews);
  assert.equal(issueState("invoice-timeout"), "Pending deploy");
  run(ctx, "start-deployment", { outcome: "success" }, deliveryViews);
  assert.equal(issueState("invoice-timeout"), "Closed");
  run(ctx, "record-issue-recurrence");
  assert.equal(issueState("invoice-timeout"), "Open");
  run(ctx, "change-issue-state", { status: "Ignored" });
  run(ctx, "record-issue-recurrence");
  assert.equal(issueState("invoice-timeout"), "Ignored");
  run(ctx, "merge-issues");
  assert.equal(issueState("invoice-retry"), undefined);
  const merged = run(ctx, "inspect-occurrences");
  assert.equal(rows(merged, "Occurrences").length, 4);
  run(ctx, "unmerge-issues");
  assert.equal(issueState("invoice-retry"), "Open");
  assert.equal(rows(run(ctx, "inspect-occurrences"), "Occurrences").length, 3);
  assert.ok(
    !get(sample("viewer"), "issues")
      .actions.find(({ id }) => id === "merge-issues")
      .roles.includes("viewer"),
  );
  console.log(
    "Verified recurrence rules and merge reversal with disposed issue groups",
  );
});

test("serving traffic remains available through telemetry failures", () => {
  const ctx = sample();
  ctx.state.traffic = { [ctx.scope.revision]: 70, "canary-revision": 30 };
  ctx.state.latestBuilt = "failed-build";
  ctx.state.latestReady = "canary-revision";
  const denied = run(ctx, "inspect-health-window", { sourceState: "Denied" });
  assert.equal(denied.facts["Latest built"], "failed-build");
  assert.equal(denied.facts["Latest available"], "canary-revision");
  assert.deepEqual(
    rows(denied, "Serving traffic").map(({ cells }) => cells.Share),
    ["70%", "30%"],
  );
  assert.equal(rows(denied, "Application telemetry").length, 0);
  assert.equal(
    run(ctx, "inspect-health-window", { sourceState: "Zero requests" })
      .sections[1].rows[0].cells.Value,
    "0",
  );
  assert.ok(
    get(ctx, "logs")
      .actions[0].fields.find(({ key }) => key === "revision")
      .options.some(({ value }) => value === "canary-revision"),
  );
});

test("archive delivery remains pending without a receipt and scoped to its environment", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  assert.equal(run(dev, "configure-fixture-drain").status, "pending");
  assert.equal(
    run(dev, "verify-fixture-drain", { delivery: "Writer permission denied" })
      .status,
    "pending",
  );
  assert.equal(
    run(dev, "verify-fixture-drain", { delivery: "Received" }).status,
    "verified",
  );
  assert.equal(get(prod, "log-drain").facts["Delivery state"], "Disabled");
});

test("scheduled command alerts deduplicate failures until a success resets delivery", () => {
  const ctx = sample();
  const command = (outcome) =>
    run(ctx, "simulate-fixture-command-alert", { outcome });
  assert.equal(command("Failure").facts["Failure alert deliveries"], "1");
  command("Success");
  assert.equal(command("Failure").facts["Failure alert deliveries"], "2");
  assert.equal(command("Failure").facts["Failure alert deliveries"], "2");
  const schedule = run(ctx, "change-fixture-command-time", {
    preset: "Custom daily UTC",
    hour: "23",
    minute: "45",
  });
  assert.equal(schedule.facts.UTC, "45 23 * * *");
  assert.match(schedule.facts["Next run"], /T23:45:00.000Z$/);
});

test("personal rules inherit organization and app defaults with mixed environment overrides", () => {
  const db = world();
  const dev = context(db, "operator", "nd-dev");
  const prod = context(db, "operator", "nd-prod");
  const viewer = context(db, "viewer", "nd-dev");
  const acme = context(db, "admin", "ac-dev");
  const preview = (ctx, environment, outcome) =>
    run(ctx, "preview-personal-event", {
      level: "Environment",
      environment,
      outcome,
    }).facts;
  run(dev, "set-email-organization-rules", {
    category: "default",
    delivery: "All",
  });
  run(dev, "set-email-application-rules", {
    category: "default",
    delivery: "Failures",
  });
  run(dev, "set-email-environment-rules", {
    category: "Commands",
    delivery: "Never",
  });
  assert.match(
    get(dev, "personal-notifications").sections.at(-1).description,
    /Mixed/,
  );
  assert.equal(preview(dev, "Deployments", "Failure").Delivery, "Would send");
  assert.equal(preview(dev, "Deployments", "Success").Delivery, "Suppressed");
  assert.equal(preview(dev, "Commands", "Failure").Delivery, "Suppressed");
  assert.equal(preview(prod, "Commands", "Failure").Delivery, "Would send");
  assert.equal(
    preview(viewer, "Commands", "Failure").Source,
    "Fixture default",
  );
  assert.equal(preview(acme, "Commands", "Failure").Source, "Fixture default");
  run(dev, "set-email-environment-rules", {
    category: "Commands",
    delivery: "Inherit",
  });
  assert.equal(
    preview(dev, "Commands", "Failure").Source,
    "application:NotaryDash",
  );
});

test("Slack routing verifies permitted delivery, revocation, removal, reauthorization and fallback", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const acme = context(db, "admin", "ac-dev");
  const viewer = context(db, "viewer", "nd-dev");
  const testDelivery = (ctx, receipt = "Received") =>
    run(ctx, "test-shared-slack-event", {
      level: "Environment",
      environment: "Deployments",
      outcome: "Failure",
      receipt,
    });
  const workspace = (change, extra) =>
    run(dev, "manage-shared-slack", { change, ...extra });
  workspace("Connect");
  run(dev, "set-slack-organization-rules", {
    category: "default",
    delivery: "All",
  });
  run(dev, "set-slack-environment-rules", {
    category: "Deployments",
    delivery: "Failures",
  });
  run(dev, "set-shared-slack-channels", {
    organization: "Platform alerts",
    application: "Operations triage",
    environment: "Platform alerts",
  });
  assert.equal(testDelivery(dev).facts.Destination, "Platform alerts");
  assert.equal(testDelivery(prod).facts.Destination, "Operations triage");
  assert.equal(testDelivery(dev, "Delayed").status, "pending");
  assert.equal(testDelivery(dev, "Rejected").status, "failed");
  assert.equal(testDelivery(dev).status, "verified");
  workspace("Remove destination", { remove: "Platform alerts" });
  assert.equal(testDelivery(dev).facts.Delivery, "Destination unavailable");
  assert.equal(testDelivery(prod).status, "verified");
  workspace("Revoke");
  assert.equal(testDelivery(prod).facts.Delivery, "Reauthorization required");
  workspace("Reauthorize");
  assert.equal(testDelivery(dev).facts.Delivery, "Destination unavailable");
  workspace("Restore destination", { restore: "Platform alerts" });
  assert.equal(testDelivery(dev).status, "verified");
  assert.equal(testDelivery(acme).facts.Delivery, "Disconnected");
  assert.ok(
    !get(viewer, "shared-slack-routing")
      .actions.find(({ id }) => id === "set-shared-slack-channels")
      .roles.includes("viewer"),
  );
});

test("history pages and tail checkpoints preserve filters and never mix older search results", () => {
  const ctx = sample("viewer");
  const newest = run(ctx, "query-logs");
  const older = newest.links.find((link) => link.label === "Older entries");
  assert.equal(older.values.period, "60");
  const next = run(ctx, older.action, older.values);
  assert.equal(next.facts.Page, "2 of 3");
  assert.notEqual(
    rows(newest, "Matching entries")[0].id,
    rows(next, "Matching entries")[0].id,
  );

  const initial = run(ctx, "inspect-log-stream", {
    stream: "Start",
    source: "Request",
  });
  assert.equal(initial.facts.Stream, "Running fixture");
  const checkpoint = initial.links.find(
    ({ label }) => label === "Simulate interruption",
  );
  const gap = run(ctx, checkpoint.action, checkpoint.values);
  const resume = gap.links.find(({ label }) => label === "Resume from overlap");
  const recovered = run(ctx, resume.action, resume.values);
  assert.equal(recovered.facts.Source, "Request");
  assert.equal(initial.facts.Start, recovered.facts.Start);
  assert.ok(
    rows(recovered, "Recovered entries").every(
      ({ cells }) => cells.Source === "Request",
    ),
  );
});

test("alert acknowledgment and occurrence inspection stay scoped and role-aware", () => {
  const db = world();
  const operator = context(db, "operator", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const viewer = context(db, "viewer", "nd-dev");
  run(operator, "update-alert-status", { status: "Acknowledged" });
  run(operator, "update-alert-status", { status: "Acknowledged" });
  assert.equal(
    rows(run(viewer, "inspect-alert-history"), "Acknowledgment history").length,
    1,
  );
  assert.equal(
    rows(run(prod, "inspect-alert-history"), "Acknowledgment history").length,
    0,
  );
  assert.ok(
    !get(viewer, "alerts")
      .actions.find(({ id }) => id === "update-alert-status")
      .roles.includes("viewer"),
  );
  run(operator, "update-alert-status", { status: "Open" });
  assert.equal(
    rows(run(viewer, "inspect-alert-history"), "Acknowledgment history").length,
    2,
  );

  const unknown = run(viewer, "inspect-issue-occurrence", {
    occurrence: "invoice-timeout-1",
  });
  assert.equal(unknown.facts.Commit, "Unavailable");
  assert.equal(rows(unknown, "Source frame").length, 0);
  const source = run(viewer, "inspect-issue-occurrence", {
    occurrence: "invoice-retry-1",
    frame: "Surrounding lines",
  });
  assert.match(source.facts.Commit, /^fixture-source-/);
  assert.equal(rows(source, "InvoiceController.js").length, 3);
  assert.equal(rows(source, "Trigger context")[0].details.payload, "Redacted");
});
test("new environments without a deployment render safe empty observability states", () => {
  const ctx = sample();
  Object.assign(ctx.scope, {
    status: "Ready",
    deployed: "",
    revision: "Not deployed",
    requests: 0,
  });
  ctx.state.traffic = {};
  ctx.state.latestBuilt = "Not deployed";
  ctx.state.latestReady = "Not deployed";
  assert.equal(rows(get(ctx, "health"), "Application telemetry").length, 0);
  assert.equal(rows(get(ctx, "health"), "Serving traffic").length, 0);
  assert.equal(get(ctx, "health").facts["Latest deployment"], "Not deployed");
  assert.equal(rows(get(ctx, "logs"), "Matching entries").length, 0);
  assert.equal(rows(get(ctx, "issues"), "Issue groups").length, 0);
  assert.equal(rows(get(ctx, "alerts"), "Environment alerts").length, 0);
  assert.equal(rows(get(ctx, "command-alerts"), "Command history").length, 0);
  assert.equal(get(ctx, "command-alerts").facts["Next run"], "Paused");
  assert.throws(
    () => run(ctx, "simulate-fixture-command-alert", { outcome: "Failure" }),
    { code: 409 },
  );
});
test("trace inspection verifies a fixture receipt only in an enabled environment", () => {
  const dev = sample("admin");
  const prod = sample("admin", "nd-prod");
  assert.equal(
    run(dev, "inspect-fixture-tracing").facts.Ingest,
    "Disconnected",
  );
  run(dev, "set-fixture-tracing", { enabled: "Enabled" });
  assert.equal(
    run(dev, "inspect-fixture-tracing", { source: "Delayed" }).facts.Ingest,
    "Delayed",
  );
  const trace = run(dev, "inspect-fixture-tracing");
  assert.equal(
    rows(trace, "Scoped Trace results")[0].cells.Service,
    dev.scope.resource,
  );
  assert.equal(
    run(prod, "inspect-fixture-tracing").facts.Ingest,
    "Disconnected",
  );
});

test("custom cron validates ranges and computes calendar-aware UTC runs", () => {
  const monday = Date.parse("2026-12-14T10:05:00Z");
  assert.equal(nextCron("*/10 10 1-5 * 1", monday), "2026-12-14T10:10:00.000Z");
  assert.equal(nextCron("15 2 29 2 *", monday), "2028-02-29T02:15:00.000Z");
  assert.throws(() => nextCron("61 10 * * *", monday), { code: 400 });
  assert.throws(() => nextCron("0 0 31 2 *", monday), { code: 400 });
  const ctx = sample();
  assert.throws(
    () =>
      run(ctx, "change-fixture-command-time", {
        preset: "Custom cron",
        expression: "bad",
      }),
    { code: 400 },
  );
  assert.equal(
    run(ctx, "change-fixture-command-time", {
      preset: "Custom cron",
      expression: "0 10 * * 1,3",
    }).facts.UTC,
    "0 10 * * 1,3",
  );
});

test("resource samples stay scoped and distinguish idle, unavailable and undeployed workloads", () => {
  const ctx = sample("viewer", "nd-dev");
  const inspect = (options = {}) =>
    run(ctx, "inspect-resource-metrics", options);
  const worker =
    "projects/notarydash/locations/us-west1/workerPools/invoice-worker";
  const service = inspect({ period: "15 minutes" });
  const queue = inspect({ resource: worker, period: "24 hours" });
  assert.equal(service.facts.Workload, ctx.scope.resource);
  assert.equal(queue.facts.Workload, worker);
  assert.equal(queue.facts.Project, ctx.scope.project);
  assert.equal(queue.facts.Window, "24 hours");
  assert.equal(rows(service, "Samples").at(-1).cells.Memory, "53%");
  assert.deepEqual(rows(queue, "Samples").at(-1).cells, {
    Sample: "3",
    CPU: "91%",
    Memory: "71%",
  });
  assert.throws(
    () => inspect({ resource: worker.replace("notarydash", "acme-labs") }),
    { code: 400 },
  );
  for (const sourceState of ["No data", "Delayed", "Denied", "Failed"]) {
    const empty = inspect({ sourceState });
    assert.deepEqual(rows(empty, "Samples"), []);
    assert.equal(empty.facts.Source, sourceState);
  }
  assert.equal(
    rows(inspect({ sourceState: "Zero requests" }), "Samples")[0].cells.CPU,
    "0%",
  );
  ctx.scope.deployed = "";
  for (const sourceState of ["Ready", "Zero requests"]) {
    const initial = inspect({ sourceState });
    assert.deepEqual(rows(initial, "Samples"), []);
    assert.equal(initial.facts.Source, "Not deployed");
    assert.match(initial.sections[0].empty, /not deployed/i);
  }
  assert.match(inspect({ sourceState: "Denied" }).sections[0].empty, /denied/i);
});
