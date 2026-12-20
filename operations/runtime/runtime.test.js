import assert from "node:assert/strict";
import test from "node:test";
import { context, sample, world } from "../../server/lab/sample.js";
import { validate } from "../../server/lab/kit.js";
import { captureWeb, deployedWeb } from "./web.js";
import { schedulerOwner } from "./schedules.js";
import { fromLocal, nextDaily, utc } from "./time.js";
import { views } from "./index.js";

const view = (ctx, id) => views(ctx).find((item) => item.id === id);
const operation = (ctx, id) =>
  views(ctx)
    .flatMap((item) => item.actions)
    .find((item) => item.id === "runtime-" + id);
function run(ctx, id, inputs = {}) {
  const op = operation(ctx, id);
  assert.ok(op.roles.includes(ctx.role), "operation is denied for this role");
  assert.ok(!op.disabled, op.disabled);
  const raw = Object.fromEntries(
    op.fields.map((field) => [field.key, field.value]),
  );
  Object.assign(raw, inputs);
  const data = Object.fromEntries(
    Object.entries(raw).filter(([key]) => {
      const condition = op.fields.find((field) => field.key === key)?.when;
      return !condition || raw[condition.key] === condition.value;
    }),
  );
  return op.run(validate(op.fields, data));
}

function deploy(ctx, revision) {
  ctx.state.applied.push(...ctx.state.pending.splice(0));
  ctx.scope.revision = revision;
  ctx.scope.deployed = new Date().toISOString();
  ctx.state.traffic = { [revision]: 100 };
}
const rowBy = (page, id) =>
  page.sections.flatMap((section) => section.rows).find((row) => row.id === id);

test("architecture exposes exact scope and dependencies without sharing fixtures across environments or tenants", () => {
  const db = world();
  const dev = context(db, "admin", "nd-dev");
  const prod = context(db, "admin", "nd-prod");
  const other = context(db, "admin", "ac-dev");
  const architecture = view(dev, "workloads");
  assert.equal(architecture.title, "Workloads");
  assert.equal(architecture.facts.Resource, dev.scope.resource);
  assert.equal(architecture.facts.Region, "us-west1");
  assert.ok(
    rowBy(architecture, "database").links.some(
      (link) => link.view === "databases",
    ),
  );
  assert.notEqual(
    view(prod, "workloads").facts.Resource,
    architecture.facts.Resource,
  );
  assert.equal(view(other, "workloads").facts.Project, "acme-labs");
  run(dev, "queue-pause", { queue: "default" });
  assert.equal(prod.state.runtime.queues[0].paused, false);
  assert.equal(other.state.runtime.queues[0].paused, false);
  assert.throws(() => context(db, "viewer", "nd-prod"), { code: 403 });
});

test("roles limit lifecycle, purge, secret references and console operations", () => {
  const viewer = sample("viewer");
  for (const change of [
    "environment-lifecycle",
    "queue-purge",
    "web-settings",
    "console-open",
    "command-run",
  ])
    assert.ok(!operation(viewer, change).roles.includes("viewer"));
  assert.equal(run(viewer, "command-eligibility").facts.Eligibility, "Denied");
  assert.equal(operation(viewer, "command-inspect").readOnly, true);
  assert.ok(
    !operation(sample("operator"), "queue-job-delete").roles.includes(
      "operator",
    ),
  );
  assert.ok(
    !operation(sample("finance"), "command-inspect").roles.includes("finance"),
  );
});

test("capacity is staged with scoped preview, validated bounds, and verified health and egress after deployment", () => {
  const ctx = sample();
  const op = operation(ctx, "web-capacity");
  assert.equal(
    op.preview({ min: 2, max: 5, timeout: 75 }).target,
    ctx.scope.resource,
  );
  assert.throws(
    () => run(ctx, "web-capacity", { min: 4, max: 1 }),
    /cannot exceed/,
  );
  assert.throws(
    () => run(ctx, "web-capacity", { concurrency: 1.5 }),
    /whole number/,
  );
  assert.equal(
    run(ctx, "web-capacity", { outcome: "unknown" }).status,
    "unknown",
  );
  assert.equal(ctx.state.pending.length, 0);
  run(ctx, "web-capacity", { min: 2, max: 5, timeout: 75 });
  assert.equal(
    rowBy(view(ctx, "runtime-web"), "web-capacity").cells.Replicas,
    "2–4",
  );
  deploy(ctx, "synthetic-web-release");
  assert.equal(
    rowBy(view(ctx, "runtime-web"), "web-capacity").cells.Replicas,
    "2–5",
  );
  assert.equal(
    run(ctx, "web-health", { sample: "blocked" }).facts.Egress,
    "Denied by fixture policy",
  );
  assert.equal(
    run(ctx, "web-health", { sample: "ready" }).facts.Egress,
    "Fixture endpoint reachable",
  );
});

test("runtime build and secrets are reference-only and activate after delivery", () => {
  const ctx = sample();
  assert.throws(
    () => run(ctx, "web-settings", { secret: "raw value" }),
    /valid Secret reference/,
  );
  assert.equal(
    run(ctx, "web-settings", {
      php: "8.5",
      secret: "Rotated application key",
      timeout: 90,
    }).status,
    "verified",
  );
  assert.equal(ctx.state.pending.length, 2);
  assert.equal(view(ctx, "runtime-web").facts["Runtime image"], "PHP 8.4");
  deploy(ctx, "runtime-settings-release");
  assert.equal(view(ctx, "runtime-web").facts["Runtime image"], "PHP 8.5");
  assert.equal(
    view(ctx, "runtime-web").facts["Application key"],
    "Rotated application key (reference)",
  );
  assert.equal(
    rowBy(view(ctx, "runtime-web"), "web-capacity").cells.Timeout,
    "90s",
  );
});

test("captured runtime stays bound to its serving revision through new edits and rollback", () => {
  const ctx = sample();
  const original = ctx.scope.revision;
  const runtime = () => ctx.state.runtime;
  views(ctx);
  const baseline = captureWeb(ctx, runtime());
  run(ctx, "web-settings", { php: "8.3", timeout: 70 });
  const queued = captureWeb(ctx, runtime());
  run(ctx, "web-settings", { php: "8.5", timeout: 90 });
  const desired = captureWeb(ctx, runtime());
  ctx.state.delivery = {
    releases: [
      { revision: original, webSnapshot: baseline },
      { revision: "one", webSnapshot: queued },
      { revision: "two", webSnapshot: desired },
    ],
  };

  assert.equal(deployedWeb(ctx, runtime()).runtime.php, "8.4");
  ctx.scope.revision = "one";
  assert.equal(deployedWeb(ctx, runtime()).runtime.php, "8.3");
  assert.equal(deployedWeb(ctx, runtime()).capacity.timeout, 70);
  assert.equal(captureWeb(ctx, runtime()).runtime.php, "8.5");
  assert.equal(captureWeb(ctx, runtime()).capacity.timeout, 90);

  ctx.scope.revision = "two";
  assert.equal(deployedWeb(ctx, runtime()).runtime.php, "8.5");
  ctx.scope.revision = original;
  assert.deepEqual(deployedWeb(ctx, runtime()), baseline);
  assert.equal(ctx.state.pending.length, 2);
});

test("probe capabilities distinguish startup TCP from readiness and expose unhealthy, timeout and recovery", () => {
  const ctx = sample();
  assert.throws(
    () => run(ctx, "web-readiness-probe", { type: "tcp" }),
    /valid Readiness probe/,
  );
  assert.throws(
    () =>
      run(ctx, "web-startup-probe", { type: "tcp", deadline: 8, interval: 4 }),
    /shorter/,
  );
  run(ctx, "web-readiness-probe", {
    type: "grpc",
    grpcPort: 8079,
    service: "app.health.Readiness",
  });
  deploy(ctx, "probe-release");
  const probe = rowBy(view(ctx, "runtime-web"), "readiness");
  assert.equal(probe.details.port, 8079);
  assert.equal(probe.details.type, "grpc");
  assert.equal(
    run(ctx, "web-health", { phase: "readiness", sample: "unhealthy" }).facts[
      "Instance health"
    ],
    "Unhealthy",
  );
  const timeout = run(ctx, "web-health", {
    phase: "readiness",
    sample: "timeout",
  });
  assert.equal(timeout.facts["Instance health"], "Timed out");
  assert.equal(
    timeout.facts["Effective revision traffic"],
    "probe-release 100%",
  );
  assert.match(
    run(ctx, "web-health", { sample: "recovered" }).facts["Instance health"],
    /after a failed probe/,
  );
});

test("suspend retains data and history, interrupts sessions and restores configured traffic", () => {
  const ctx = sample();
  const session = run(ctx, "console-open");
  const sessionId = session.facts.Session;
  const revision = ctx.scope.revision;
  assert.equal(
    run(ctx, "environment-lifecycle", { outcome: "failed" }).status,
    "failed",
  );
  assert.equal(ctx.scope.status, "Running");
  run(ctx, "environment-lifecycle");
  assert.equal(ctx.scope.status, "Stopped");
  assert.equal(ctx.scope.revision, revision);
  assert.equal(
    run(ctx, "command-inspect", { execution: sessionId }).facts.Status,
    "Terminated",
  );
  assert.deepEqual(
    rowBy(view(ctx, "workloads"), "web").details.effectiveTraffic,
    {},
  );
  assert.equal(
    rowBy(view(ctx, "workloads"), "database").cells.State,
    "Retained",
  );
  assert.throws(() => run(ctx, "command-run"), /Resume this environment/);
  assert.throws(() => run(ctx, "queue-resume"), /Resume this environment/);
  assert.equal(run(ctx, "queue-job-inspect").facts.Status, "Failed");
  run(ctx, "environment-lifecycle");
  assert.equal(ctx.scope.status, "Running");
  assert.deepEqual(
    rowBy(view(ctx, "workloads"), "web").details.effectiveTraffic,
    { [revision]: 100 },
  );
});

test("suspension interrupts tracked retries, requeues other active jobs and preserves manual pauses", () => {
  const ctx = sample();
  view(ctx, "runtime-queues");
  const [queue] = ctx.state.runtime.queues;
  const { waiting, active, completed } = queue;
  const id = run(ctx, "queue-job-inspect").facts.Job;
  const attempt = run(ctx, "queue-job-retry", { job: id }).facts.Attempt;
  run(ctx, "queue-pause");
  run(ctx, "environment-lifecycle");
  assert.equal(
    rowBy(view(ctx, "runtime-queues"), "default").cells["In flight"],
    "0",
  );
  assert.equal(queue.waiting, waiting + active);
  assert.equal(queue.completed, completed);
  const stopped = run(ctx, "queue-job-inspect", { job: id });
  assert.equal(stopped.facts.Status, "Failed");
  const history = stopped.sections[0].rows[0];
  assert.equal(history.id, attempt);
  assert.equal(history.cells.State, "Interrupted");
  assert.equal(history.details.finishedAt, ctx.state.runtime.stoppedAt);
  assert.throws(
    () => run(ctx, "queue-job-reconcile", { job: id }),
    /Resume this environment/,
  );

  run(ctx, "environment-lifecycle");
  assert.equal(queue.active, 0);
  assert.throws(
    () => run(ctx, "queue-job-retry", { job: id }),
    /Resume queue intake/,
  );
  run(ctx, "queue-resume");
  assert.notEqual(
    run(ctx, "queue-job-retry", { job: id }).facts.Attempt,
    attempt,
  );
  assert.equal(
    run(ctx, "queue-job-reconcile", { job: id }).facts.Outcome,
    "Succeeded",
  );
  assert.equal(queue.completed, completed + 1);
  assert.equal(queue.active, 0);
});

test("worker provisioning moves submitted to ready and can record rejected or unavailable read-back", () => {
  const ctx = sample();
  assert.throws(
    () => run(ctx, "worker-create", { name: "wrong name" }),
    /lowercase worker name/,
  );
  assert.equal(
    run(ctx, "worker-create", { name: "index-worker", outcome: "failed" })
      .status,
    "failed",
  );
  assert.equal(
    run(ctx, "worker-create", { name: "index-worker" }).status,
    "pending",
  );
  assert.equal(
    rowBy(view(ctx, "runtime-workers"), "index-worker").status,
    "Submitted",
  );
  assert.equal(
    run(ctx, "worker-reconcile", {
      worker: "index-worker",
      observed: "waiting",
    }).status,
    "pending",
  );
  assert.equal(
    run(ctx, "worker-reconcile", { worker: "index-worker", observed: "failed" })
      .status,
    "failed",
  );
  assert.equal(
    run(ctx, "worker-reconcile", { worker: "index-worker", observed: "ready" })
      .status,
    "verified",
  );
  assert.equal(
    rowBy(view(ctx, "runtime-workers"), "index-worker").status,
    "Ready",
  );
  assert.throws(
    () => run(ctx, "worker-create", { name: "index-worker" }),
    /already exists/,
  );
});

test("worker limits verify throughput and drains; typed queue and approved custom processes restart", () => {
  const ctx = sample();
  const config = run(ctx, "worker-configure", {
    worker: "background",
    min: 2,
    max: 4,
    concurrency: 6,
    drain: 75,
  });
  assert.equal(config.facts["Sample jobs / minute"], "36");
  assert.equal(config.facts["Graceful drain"], "75s grace");
  assert.throws(
    () =>
      run(ctx, "worker-add-process", {
        name: "managed-queue-worker",
        kind: "queue",
        count: 1.5,
      }),
    /whole number/,
  );
  run(ctx, "worker-add-process", {
    name: "managed-queue-worker",
    kind: "queue",
  });
  run(ctx, "worker-add-process", { name: "safe-events", kind: "events" });
  const process = rowBy(
    view(ctx, "runtime-workers"),
    "background/managed-queue-worker",
  );
  assert.equal(process.details.queue, "default");
  assert.equal(process.details.tries, 3);
  assert.equal(
    run(ctx, "worker-restart", {
      process: "background/safe-events",
      outcome: "unknown",
    }).status,
    "unknown",
  );
  run(ctx, "worker-restart", { process: "background/safe-events" });
  assert.match(
    run(ctx, "worker-process-history", { process: "background/safe-events" })
      .detail,
    /graceful drain completed/,
  );
});

test("managed queue provisioning preserves type and receiver and surfaces empty and saturation", () => {
  const ctx = sample("admin", "nd-prod");
  const defaultQueue = rowBy(view(ctx, "runtime-queues"), "default");
  assert.equal(defaultQueue.status, "Saturated");
  assert.equal(
    run(ctx, "queue-create", { name: "ordered-index", type: "FIFO" }).status,
    "pending",
  );
  assert.equal(
    rowBy(view(ctx, "runtime-queues"), "ordered-index").status,
    "Submitted",
  );
  assert.equal(
    run(ctx, "queue-reconcile", { queue: "ordered-index", outcome: "unknown" })
      .status,
    "unknown",
  );
  run(ctx, "queue-reconcile", { queue: "ordered-index" });
  assert.equal(
    rowBy(view(ctx, "runtime-queues"), "ordered-index").status,
    "Empty",
  );
  const queue = ctx.state.runtime.queues[1];
  assert.equal(queue.target, "background");
  assert.throws(
    () => run(ctx, "queue-limits", { queue: queue.id, min: 5, max: 2 }),
    /cannot exceed/,
  );
  run(ctx, "queue-limits", {
    queue: queue.id,
    min: 2,
    max: 3,
    attempts: 7,
    timeout: 120,
  });
  assert.equal(queue.attempts, 7);
  assert.equal(queue.timeout, 120);
  assert.equal(queue.type, "FIFO");
});

test("FIFO queue submission rejects a ready relay-only pool even when another pool consumes queues", () => {
  const ctx = sample();
  run(ctx, "worker-create", { name: "event-relay", process: "events" });
  run(ctx, "worker-reconcile", { worker: "event-relay" });
  assert.throws(
    () =>
      run(ctx, "queue-create", {
        name: "ordered-events",
        type: "FIFO",
        worker: "event-relay",
      }),
    /ready FIFO consumer/,
  );
  assert.equal(rowBy(view(ctx, "runtime-queues"), "ordered-events"), undefined);
  assert.equal(
    run(ctx, "queue-create", { name: "regular-events", worker: "event-relay" })
      .status,
    "pending",
  );
});

test("FIFO reconciliation checks live consumer state and recovery preserves backlog", () => {
  const ctx = sample();
  run(ctx, "worker-create", { name: "queue-receiver", process: "queue" });
  run(ctx, "worker-reconcile", { worker: "queue-receiver" });
  run(ctx, "queue-create", {
    name: "ordered-events",
    type: "FIFO",
    worker: "queue-receiver",
  });
  const { queues, workers } = ctx.state.runtime;
  const queue = queues.find((item) => item.id === "ordered-events");
  const pool = workers.find((item) => item.id === "queue-receiver");
  queue.waiting = 7;
  const reconcile = () => run(ctx, "queue-reconcile", { queue: queue.id });
  assert.throws(reconcile, /ready FIFO consumer/);
  run(ctx, "worker-add-process", {
    worker: pool.id,
    name: "ordered-consumer",
    kind: "queue",
    queue: queue.id,
  });
  const consumer = pool.processes.at(-1);
  for (const status of ["Stopped", "Unknown", undefined]) {
    consumer.status = status;
    assert.throws(reconcile, /ready FIFO consumer/);
  }
  consumer.status = "Ready";
  pool.status = "Stopped";
  assert.throws(reconcile, /ready FIFO consumer/);
  pool.status = "Ready";
  pool.processes.pop();
  assert.throws(reconcile, /ready FIFO consumer/);
  assert.equal(queue.status, "Submitted");
  assert.equal(queue.waiting, 7);

  pool.processes.push(consumer);
  assert.equal(reconcile().facts.Waiting, "7");
  assert.equal(queue.status, "Ready");
  assert.equal(queue.waiting, 7);
  consumer.status = "Stopped";
  assert.equal(
    rowBy(view(ctx, "runtime-queues"), queue.id).status,
    "Receiver unavailable",
  );
  run(ctx, "queue-pause", { queue: queue.id });
  assert.throws(
    () => run(ctx, "queue-resume", { queue: queue.id }),
    /ready FIFO consumer/,
  );
  run(ctx, "worker-restart", { process: `${pool.id}/${consumer.id}` });
  run(ctx, "queue-resume", { queue: queue.id });
  assert.equal(queue.waiting, 7);
  assert.equal(
    rowBy(view(ctx, "runtime-queues"), queue.id).status,
    "Processing",
  );
});

test("pause and purge are separate, exact queue confirmation preserves in-flight jobs", () => {
  const ctx = sample();
  view(ctx, "runtime-queues");
  const queue = ctx.state.runtime.queues[0];
  run(ctx, "queue-pause");
  assert.equal(queue.paused, true);
  assert.equal(queue.active, 2);
  assert.equal(queue.waiting, 12);
  assert.throws(
    () => run(ctx, "queue-purge", { confirm: "other" }),
    /exact queue name/,
  );
  assert.equal(operation(ctx, "queue-purge").destructive, true);
  run(ctx, "queue-purge", { confirm: "default" });
  assert.equal(queue.active, 2);
  assert.equal(queue.waiting, 0);
  assert.equal(queue.paused, true);
  run(ctx, "queue-resume");
  assert.equal(queue.paused, false);
});

test("failed queue retry has stable attempts, protects against duplicates and supports recovery and removal", () => {
  const ctx = sample();
  const id = run(ctx, "queue-job-inspect").facts.Job;
  run(ctx, "queue-pause");
  assert.throws(
    () => run(ctx, "queue-job-retry", { job: id }),
    /Resume queue intake/,
  );
  run(ctx, "queue-resume");
  const queued = run(ctx, "queue-job-retry", { job: id });
  assert.equal(queued.status, "pending");
  assert.match(queued.facts.Attempt, /attempt-4$/);
  const stale = operation(ctx, "queue-job-retry");
  assert.throws(
    () => stale.run({ job: id, outcome: "ok" }),
    /outstanding retry/,
  );
  assert.equal(
    run(ctx, "queue-job-reconcile", { job: id, outcome: "unknown" }).status,
    "unknown",
  );
  assert.equal(
    run(ctx, "queue-job-reconcile", { job: id, outcome: "failed" }).facts
      .Outcome,
    "Failed",
  );
  assert.equal(
    run(ctx, "queue-job-retry", { job: id }).facts.Attempt,
    id + "-attempt-5",
  );
  assert.equal(
    run(ctx, "queue-job-reconcile", { job: id }).facts.Outcome,
    "Succeeded",
  );
  const record = run(ctx, "queue-job-inspect", { job: id });
  assert.equal(record.facts.Attempts, "5");
  assert.equal(record.sections[0].rows.length, 2);
  const removal = sample();
  run(removal, "queue-job-delete", { job: id, confirm: id });
  assert.equal(view(removal, "runtime-queues").sections[1].rows.length, 0);
});

test("command source filters persist by environment and role with read-only detail and output", () => {
  const db = world();
  const ctx = context(db, "admin", "nd-dev");
  const cli = run(ctx, "command-inspect");
  assert.equal(cli.facts.Source, "CLI");
  assert.equal(cli.facts["Exit code"], "0");
  run(ctx, "command-filter", { source: "API" });
  assert.equal(ctx.state.runtime.commandFilters.admin, "API");
  assert.equal(Object.hasOwn(ctx.state, "commandFilters"), false);
  assert.equal(
    view(ctx, "runtime-commands").sections[0].empty,
    "No API entries in this environment.",
  );
  assert.equal(view(ctx, "runtime-commands").sections[0].rows.length, 0);
  run(ctx, "command-filter", { source: "CLI" });
  const count = ctx.state.runtime.commands.length;
  assert.equal(run(ctx, "command-output").detail, cli.detail);
  assert.equal(ctx.state.runtime.commands.length, count);
  assert.equal(
    view(context(db, "operator", "nd-dev"), "runtime-commands").facts[
      "Command source"
    ],
    "All commands",
  );
  assert.equal(
    view(context(db, "admin", "nd-prod"), "runtime-commands").facts[
      "Command source"
    ],
    "All commands",
  );
});

test("bounded commands have independent runs, IDs, outcome reconciliation and deletion", () => {
  const ctx = sample();
  assert.throws(
    () => run(ctx, "command-run", { workload: "unapproved-job" }),
    /valid Approved job/,
  );
  assert.throws(
    () => run(ctx, "command-run", { limit: 101 }),
    /Maximum records/,
  );
  const first = run(ctx, "command-run");
  assert.equal(first.status, "pending");
  assert.throws(() => run(ctx, "command-run"), /already running/);
  assert.equal(
    run(ctx, "command-reconcile", {
      execution: first.facts.Execution,
      outcome: "failed",
    }).facts["Exit code"],
    "1",
  );
  const next = run(ctx, "command-run-again", {
    execution: first.facts.Execution,
  });
  assert.notEqual(next.facts.Execution, first.facts.Execution);
  assert.equal(
    run(ctx, "command-inspect", { execution: next.facts.Execution }).facts[
      "Original execution"
    ],
    first.facts.Execution,
  );
  run(ctx, "command-reconcile", {
    execution: next.facts.Execution,
    outcome: "timeout",
  });
  assert.equal(
    run(ctx, "command-inspect", { execution: next.facts.Execution }).facts[
      "Exit code"
    ],
    "124",
  );
  run(ctx, "command-delete", {
    execution: first.facts.Execution,
    confirm: first.facts.Execution,
  });
  assert.equal(
    rowBy(view(ctx, "runtime-commands"), first.facts.Execution),
    undefined,
  );
});

test("console diagnostics distinguish ownership, termination and idle expiry", () => {
  const db = world();
  const operator = context(db, "operator", "nd-dev");
  const admin = context(db, "admin", "nd-dev");
  const viewer = context(db, "viewer", "nd-dev");
  const session = run(operator, "console-open", { target: "background" }).facts
    .Session;
  assert.equal(
    run(operator, "command-inspect", { execution: session }).facts.Owner,
    "operator",
  );
  assert.equal(rowBy(view(viewer, "runtime-commands"), session), undefined);
  assert.equal(
    run(admin, "console-terminate", { execution: session }).facts.Status,
    "Terminated",
  );
  const expired = run(operator, "console-open").facts.Session;
  operator.state.runtime.commands.find(
    (item) => item.id === expired,
  ).expiresAt = 0;
  assert.match(
    run(operator, "command-inspect", { execution: expired }).facts.Status,
    /Expired/,
  );
  assert.equal(
    run(operator, "console-terminate", { execution: expired }).facts.Status,
    "Expired",
  );
});

function anchored() {
  const ctx = sample();
  views(ctx);
  ctx.state.runtime.clock = Date.parse("2027-01-04T00:00:00Z");
  return ctx;
}

test("daily schedules preview timezone, record overlap, and respect disable, suspend and reconciliation", () => {
  const ctx = anchored();
  const settings = {
    schedule: "nightly-index",
    timezone: "America/Los_Angeles",
    time: "02:00",
    enabled: true,
    outcome: "ok",
  };
  assert.equal(
    operation(ctx, "schedule-configure").preview(settings).changes["Next run"],
    "2027-01-04T10:00:00Z",
  );
  run(ctx, "schedule-configure", settings);
  run(ctx, "schedule-clock", {
    date: "2027-01-05",
    time: "11:00",
    timezone: "UTC",
  });
  const schedule = ctx.state.runtime.schedules[0];
  assert.deepEqual(
    schedule.runs.map((r) => r.status),
    ["Skipped", "Running"],
  );
  const execution = schedule.runs[1].id;
  assert.equal(
    run(ctx, "schedule-run-inspect", { run: execution }).facts.Status,
    "Running",
  );
  assert.equal(
    run(ctx, "schedule-run-reconcile", { run: execution }).facts.Status,
    "Succeeded",
  );
  run(ctx, "environment-lifecycle");
  run(ctx, "schedule-clock", {
    date: "2027-01-06",
    time: "11:00",
    timezone: "UTC",
  });
  assert.equal(schedule.runs[0].status, "Missed");
  run(ctx, "environment-lifecycle");
  run(ctx, "schedule-configure", { ...settings, enabled: false });
  const count = schedule.runs.length;
  run(ctx, "schedule-clock", {
    date: "2027-01-07",
    time: "11:00",
    timezone: "UTC",
  });
  assert.equal(schedule.runs.length, count);
});

test("framework scheduler owner changes after delivery and protects its pool from sleep", () => {
  const ctx = anchored();
  run(ctx, "scheduler-placement", { owner: "background" });
  assert.equal(schedulerOwner(ctx, ctx.state.runtime).target, "web");
  assert.throws(
    () => run(ctx, "worker-configure", { worker: "background", sleep: true }),
    /Move the framework scheduler/,
  );
  deploy(ctx, "scheduler-release");
  assert.equal(run(ctx, "scheduler-eligibility").facts.Owner, "background");
  assert.equal(
    rowBy(view(ctx, "runtime-workers"), "background").details.scheduler,
    "Assigned",
  );
  run(ctx, "schedule-clock", {
    date: "2027-01-04",
    time: "04:00",
    timezone: "UTC",
  });
  assert.equal(ctx.state.runtime.scheduler.history[0].status, "Running");
  run(ctx, "environment-lifecycle");
  assert.equal(ctx.state.runtime.scheduler.history[0].status, "Interrupted");
});

test("capacity overrides activate for worker, queue and web, resolve overlap and restore baseline", () => {
  const ctx = anchored();
  const input = {
    kind: "weekly",
    date: "2027-01-04",
    time: "09:00",
    timezone: "UTC",
    duration: 120,
    min: 2,
    max: 5,
  };
  run(ctx, "capacity-create", {
    ...input,
    name: "worker-weekly",
    target: "worker/background",
  });
  run(ctx, "capacity-create", {
    ...input,
    name: "worker-peak",
    target: "worker/background",
    kind: "once",
    duration: 60,
    min: 3,
    max: 6,
  });
  run(ctx, "capacity-create", {
    ...input,
    name: "queue-peak",
    target: "queue/default",
  });
  run(ctx, "capacity-create", { ...input, name: "web-peak", target: "web" });
  run(ctx, "schedule-clock", {
    date: input.date,
    time: "09:30",
    timezone: "UTC",
  });
  let page = view(ctx, "runtime-schedules");
  assert.equal(rowBy(page, "worker-peak").cells.State, "Active");
  assert.equal(rowBy(page, "worker-weekly").cells.State, "Overridden");
  assert.equal(rowBy(page, "worker/background").cells.Effective, "3–6");
  assert.equal(rowBy(page, "queue/default").cells.Effective, "2–5");
  assert.equal(rowBy(page, "web").cells.Effective, "2–5");
  run(ctx, "schedule-clock", {
    date: input.date,
    time: "10:30",
    timezone: "UTC",
  });
  assert.equal(
    rowBy(view(ctx, "runtime-schedules"), "worker/background").cells.Policy,
    "worker-weekly",
  );
  run(ctx, "schedule-clock", {
    date: input.date,
    time: "11:01",
    timezone: "UTC",
  });
  page = view(ctx, "runtime-schedules");
  assert.equal(rowBy(page, "worker/background").cells.Effective, "1–2");
  assert.equal(rowBy(page, "web").cells.Effective, "2–4");
});

test("local scheduler clock handles missing and repeated DST times deterministically", () => {
  assert.equal(fromLocal("2027-03-14", "02:30", "America/Los_Angeles"), null);
  assert.equal(
    utc(fromLocal("2027-11-07", "01:30", "America/Los_Angeles")),
    "2027-11-07T08:30:00Z",
  );
  const before = Date.parse("2027-03-14T08:00:00Z");
  assert.equal(
    utc(nextDaily(before, "02:30", "America/Los_Angeles")),
    "2027-03-15T09:30:00Z",
  );
});

const statamicSource = {
  repository: "examples/statamic",
  root: "",
  runtime: "PHP 8.4",
  mode: "Process",
  framework: "Statamic",
};

function statamicContext() {
  const ctx = anchored();
  ctx.state.source = { ...statamicSource };
  return ctx;
}

function deployStatamic(ctx, revision) {
  const webSnapshot = captureWeb(ctx, ctx.state.runtime);
  deploy(ctx, revision);
  (ctx.state.delivery ??= { releases: [] }).releases.push({
    revision,
    webSnapshot,
    status: "Deployed",
  });
}

test("Statamic cache actions reject incompatible scoped sources", () => {
  const examples = [
    ["nd-dev", undefined],
    [
      "nd-dev",
      { repository: "examples/plain-html", mode: "Static", runtime: "HTML" },
    ],
    [
      "nd-dev",
      { ...statamicSource, repository: "notarydash/web", framework: "Laravel" },
    ],
    ["nd-dev", { ...statamicSource, repository: "examples/other" }],
    ["nd-dev", { ...statamicSource, root: "another-app" }],
    ["nd-dev", { ...statamicSource, runtime: "PHP 8.3" }],
    ["ac-dev", statamicSource],
  ];
  for (const [scope, source] of examples) {
    const ctx = sample("admin", scope);
    ctx.state.source = source;
    for (const name of ["cache-strategy", "cache-request", "cache-publish"]) {
      assert.match(operation(ctx, name).disabled, /Statamic.*fixture/);
    }
  }
});

test("Statamic cache actions recheck changed sources and serving configuration", () => {
  const ctx = statamicContext();
  run(ctx, "web-capacity", { min: 1, max: 1 });
  const configure = operation(ctx, "cache-strategy");
  ctx.state.source = {
    repository: "examples/plain-html",
    mode: "Static",
    runtime: "HTML",
  };
  assert.throws(() => configure.run({ strategy: "full" }), /Statamic.*fixture/);
  ctx.state.source = { ...statamicSource };
  run(ctx, "cache-strategy", { strategy: "full" });
  assert.match(operation(ctx, "cache-request").disabled, /Deploy the full/);
  deployStatamic(ctx, "statamic-first");
  const request = operation(ctx, "cache-request");
  const publish = operation(ctx, "cache-publish");
  assert.equal(request.disabled, undefined);
  run(ctx, "web-settings", { php: "8.3" });
  assert.match(operation(ctx, "cache-strategy").disabled, /Use PHP 8.4/);
  assert.throws(() => request.run({ request: "form" }), /Use PHP 8.4/);
  run(ctx, "web-settings", { php: "8.4" });
  ctx.state.delivery.config = { root: "another-app" };
  assert.throws(() => request.run({ request: "form" }), /Statamic.*fixture/);
  ctx.state.delivery.config.root = ".";
  ctx.state.source = { ...statamicSource, mode: "Static" };
  assert.throws(() => request.run({ request: "form" }), /Statamic.*fixture/);
  assert.throws(() => publish.run({}), /Statamic.*fixture/);
  ctx.state.source = { ...statamicSource };
  run(ctx, "cache-strategy", { strategy: "dynamic" });
  deployStatamic(ctx, "statamic-dynamic");
  assert.throws(() => request.run({ request: "form" }), /Deploy the full/);
  assert.equal(ctx.state.runtime.web.cacheRun, undefined);
});

test("Statamic cache samples require verified serving workload and traffic", () => {
  const ctx = statamicContext();
  run(ctx, "web-capacity", { min: 1, max: 1 });
  run(ctx, "cache-strategy", { strategy: "full" });
  deployStatamic(ctx, "statamic-live");
  const request = operation(ctx, "cache-request");
  ctx.state.traffic = {};
  assert.throws(() => request.run({ request: "form" }), /Route traffic/);
  ctx.state.traffic = { "statamic-live": 100 };
  const release = ctx.state.delivery.releases[0];
  Object.assign(release, { origin: "unverified", artifactPromotion: true });
  assert.match(
    operation(ctx, "cache-request").disabled,
    /Deploy a release built from/,
  );
  assert.throws(
    () => request.run({ request: "form" }),
    /Deploy a release built from/,
  );
  assert.equal(ctx.state.runtime.web.cacheRun, undefined);
});

test("Statamic full cache enforces single replica and verifies cache hits, dynamic requests, invalidation and redeploy", () => {
  const ctx = statamicContext();
  assert.throws(
    () => run(ctx, "cache-strategy", { strategy: "full" }),
    /exactly one web replica/,
  );
  run(ctx, "web-capacity", { min: 1, max: 1 });
  run(ctx, "cache-strategy", { strategy: "full" });
  assert.throws(
    () => run(ctx, "web-capacity", { min: 1, max: 2 }),
    /requires exactly one/,
  );
  deployStatamic(ctx, "cache-release-1");
  assert.equal(deployedWeb(ctx, ctx.state.runtime).cache.strategy, "full");
  assert.equal(
    run(ctx, "cache-request", { request: "form" }).title,
    "Dynamic response observed",
  );
  assert.equal(
    run(ctx, "cache-request", { request: "preview" }).title,
    "Dynamic response observed",
  );
  assert.equal(run(ctx, "cache-request").facts["Cache result"], "MISS");
  assert.equal(run(ctx, "cache-request").facts["Cache result"], "HIT");
  run(ctx, "cache-publish");
  const fresh = run(ctx, "cache-request");
  assert.equal(fresh.facts["Content version"], "2");
  assert.equal(fresh.facts["Cache result"], "MISS");
  deployStatamic(ctx, "cache-release-2");
  assert.equal(run(ctx, "cache-request").facts["Cache result"], "MISS");
  assert.throws(
    () =>
      run(ctx, "capacity-create", {
        name: "web-peak",
        date: "2027-01-05",
        target: "web",
      }),
    /requires fixed web capacity/,
  );
  assert.ok(operation(sample("admin", "nd-prod"), "cache-strategy").disabled);
});

test("new stages have no synthetic execution history before their first deployment", () => {
  const ctx = sample();
  Object.assign(ctx.scope, {
    status: "Ready",
    revision: "Not deployed",
    deployed: "",
  });
  ctx.state.traffic = {};
  const page = view(ctx, "workloads");
  assert.equal(page.status, "Awaiting deployment");
  assert.equal(view(ctx, "runtime-commands").sections[0].rows.length, 0);
  assert.equal(view(ctx, "runtime-queues").sections[1].rows.length, 0);
  assert.equal(run(ctx, "web-health").facts.Revision, "Not deployed");
  assert.throws(() => run(ctx, "command-run"), /Deploy this environment/);
  assert.throws(
    () => run(ctx, "environment-lifecycle"),
    /Deploy this environment/,
  );
  run(ctx, "web-capacity", { min: 1, max: 3 });
  deploy(ctx, "first-release");
  assert.equal(view(ctx, "workloads").status, "Running");
  assert.equal(run(ctx, "command-run").status, "pending");
});

for (const kind of ["once", "weekly"]) {
  for (const owner of ["web", "background"]) {
    test(`framework ${owner} scheduler uses the ${kind} override at each tick`, () => {
      const ctx = anchored();
      if (owner === "background") {
        run(ctx, "worker-configure", { worker: owner, sleep: true });
      }
      run(ctx, "capacity-create", {
        name: "scale-down",
        target: owner === "web" ? "web" : "worker/background",
        kind,
        date: "2027-01-05",
        time: "02:00",
        timezone: "UTC",
        duration: 120,
        min: 0,
        max: 1,
      });
      if (owner === "background") {
        run(ctx, "worker-configure", { worker: owner, sleep: false });
      }
      run(ctx, "scheduler-placement", { owner, wake: false });
      deploy(ctx, "framework-scheduler");

      const advance = (date, time) =>
        run(ctx, "schedule-clock", { date, time, timezone: "UTC" });
      const eligibility = () =>
        run(ctx, "scheduler-eligibility").facts["Effective eligibility"];
      const history = () => ctx.state.runtime.scheduler.history[0];
      assert.equal(eligibility(), "Eligible");
      advance("2027-01-04", "04:00");
      assert.equal(history().status, "Running");
      run(ctx, "schedule-run-reconcile", { run: history().id });

      advance("2027-01-05", "02:00");
      assert.equal(eligibility(), "Unavailable");
      advance("2027-01-05", "04:00");
      assert.equal(history().status, "Missed");
      assert.equal(history().reason, "Compute could not wake");
      assert.equal(eligibility(), "Eligible");
      advance("2027-01-06", "04:00");
      assert.equal(history().status, "Running");

      if (kind === "weekly") {
        advance("2027-01-12", "04:00");
        assert.equal(history().status, "Missed");
        assert.equal(eligibility(), "Eligible");
      }
    });
  }
}

test("periodic wake still runs a web tick when the effective minimum is zero", () => {
  const ctx = anchored();
  run(ctx, "scheduler-placement", { owner: "web", wake: true });
  deploy(ctx, "web-periodic-wake");
  run(ctx, "capacity-create", {
    name: "web-scale-down",
    target: "web",
    date: "2027-01-04",
    time: "02:00",
    timezone: "UTC",
    duration: 120,
    min: 0,
    max: 1,
  });
  run(ctx, "schedule-clock", {
    date: "2027-01-04",
    time: "03:00",
    timezone: "UTC",
  });
  const { facts } = run(ctx, "scheduler-eligibility");
  assert.equal(facts["Web periodic wake"], "Enabled");
  assert.equal(facts["Effective eligibility"], "Eligible");
  assert.equal(ctx.state.runtime.scheduler.history[0].status, "Running");
});

for (const kind of ["once", "weekly"]) {
  test(`Statamic cache staging observes the sandbox clock for a ${kind} override`, () => {
    const ctx = statamicContext();
    ctx.state.runtime.clock = Date.parse("2099-01-04T00:00:00Z");
    run(ctx, "web-capacity", { min: 1, max: 1 });
    run(ctx, "capacity-create", {
      name: "cache-scale-up",
      target: "web",
      kind,
      date: "2099-01-04",
      time: "02:00",
      timezone: "UTC",
      duration: 120,
      min: 2,
      max: 4,
    });
    const configure = () => run(ctx, "cache-strategy", { strategy: "full" });
    const advance = (time) =>
      run(ctx, "schedule-clock", { date: "2099-01-04", time, timezone: "UTC" });
    assert.throws(configure, /remove web capacity overrides/);
    advance("02:00");
    assert.throws(configure, /remove web capacity overrides/);
    advance("04:00");
    if (kind === "weekly") {
      assert.throws(configure, /remove web capacity overrides/);
      run(ctx, "capacity-remove", { override: "cache-scale-up" });
    }
    assert.equal(configure().title, "Configuration staged");
  });
}
