import {
  action,
  ensure,
  go,
  inspect,
  launch,
  number,
  option,
  result,
  row,
  section,
  select,
  slug,
  text,
  toggle,
} from "../../server/lab/kit.js";
import {
  bounds,
  canWrite,
  checkedOutcome,
  choices,
  find,
  integer,
  isRunning,
  read,
  replicaFields,
  requireRunning,
  runningOnly,
  scopeFacts,
  target,
  variants,
} from "./common.js";

import { schedulerOwner } from "./schedules.js";

const workerTypes = [
  option("horizon", "Laravel Horizon"),
  option("queue", "Laravel queue worker"),
  option("events", "Approved events relay"),
];
const settings = (worker) => [
  select("cpu", "vCPU", ["1", "2", "4"], String(worker.cpu)),
  select(
    "memory",
    "Memory (MiB)",
    ["1024", "2048", "4096", "8192"],
    String(worker.memory),
  ),
  ...replicaFields(worker.min, worker.max),
  toggle("sleep", "Sleep with the app", worker.sleep),
  variants(),
];

function workerSettings(v) {
  bounds(v.min, v.max);
  ensure(v.sleep || v.min > 0, "Always-on pools require at least one replica.");
  ensure(
    v.cpu !== "4" || Number(v.memory) >= 2048,
    "4 vCPU requires at least 2048 MiB.",
  );
  return {
    cpu: Number(v.cpu),
    memory: Number(v.memory),
    min: v.min,
    max: v.max,
    sleep: v.sleep,
  };
}

const processLabels = {
  horizon: "Laravel Horizon",
  queue: "Laravel queue worker",
  events: "Approved events relay",
};

export function workerView(ctx, state) {
  const { workers } = state;
  const scheduler = schedulerOwner(ctx, state);
  const pendingOwner = state.scheduler.changes?.findLast((entry) =>
    ctx.state.pending.includes(entry.marker),
  )?.target;
  const ready = workers.filter((pool) => pool.status !== "Submitted");
  const choose = (items = ready) =>
    select("worker", "Worker pool", choices(items));
  const off = runningOnly(ctx);
  const names = workers.flatMap((worker) =>
    worker.processes.map((process) => ({
      id: worker.id + "/" + process.id,
      label: `${worker.id} / ${process.id}`,
    })),
  );
  const getProcess = (id) => {
    const [pool, name] = id.split("/");
    const worker = find(ready, pool, "worker pool");
    return [worker, find(worker.processes, name, "background process")];
  };
  const actions = [
    action(
      "runtime-worker-create",
      "Add worker pool",
      "Submit named compute with an initial background process.",
      [
        text("name", "Worker pool name"),
        ...settings({ cpu: 2, memory: 4096, min: 1, max: 2, sleep: false }),
        select("process", "First process", workerTypes),
      ],
      (v) => {
        requireRunning(ctx);
        ensure(
          slug(v.name),
          "Use a lowercase worker name with 3–40 letters, digits or hyphens.",
        );
        ensure(
          !workers.some((worker) => worker.id === v.name),
          "This worker pool already exists.",
          409,
        );
        ensure(
          workers.length < 12,
          "This environment has reached its sandbox worker pool limit.",
          409,
        );
        const config = workerSettings(v);
        const resource = target(ctx, "workerPools", v.name);
        const failed = checkedOutcome(v.outcome, resource);
        if (failed) return failed;
        const process = {
          id: v.process,
          kind: v.process,
          status: "Submitted",
          count: 1,
          concurrency: 4,
          drain: 60,
          restarts: 0,
        };
        if (v.process === "queue")
          Object.assign(process, {
            connection: "Managed queue",
            queue: "default",
            backoff: 30,
            sleep: 3,
            rest: 0,
            timeout: 90,
            tries: 3,
          });
        workers.push({
          id: v.name,
          ...config,
          status: "Submitted",
          processes: [process],
        });
        return result(
          "Worker pool submitted",
          "Reconcile provisioning to confirm the first process starts. Scheduler placement is managed separately.",
          {
            status: "pending",
            facts: { Resource: resource },
            links: [
              launch("Reconcile pool", "runtime-worker-reconcile", {
                worker: v.name,
              }),
            ],
          },
        );
      },
      {
        disabled: off,
        preview: (v) => ({ target: target(ctx, "workerPools", v.name) }),
      },
    ),
    action(
      "runtime-worker-reconcile",
      "Reconcile worker provisioning",
      "Read worker provisioning and startup status.",
      [
        choose(workers.filter((p) => p.status === "Submitted")),
        select("observed", "Sandbox observation", [
          option("ready", "Process started"),
          option("failed", "Provisioning failed"),
          option("waiting", "Awaiting provider read-back"),
        ]),
      ],
      (v) => {
        requireRunning(ctx);
        const worker = find(workers, v.worker, "worker pool");
        ensure(
          worker.status === "Submitted",
          "This pool has already been reconciled.",
          409,
        );
        const resource = target(ctx, "workerPools", worker.id);
        if (v.observed === "failed") return checkedOutcome("failed", resource);
        if (v.observed === "waiting")
          return result(
            "Worker startup is unconfirmed",
            "The worker pool is still submitted.",
            { status: "pending", facts: { Resource: resource } },
          );
        worker.status = "Ready";
        worker.processes[0].status = "Ready";
        return result(
          "Worker pool ready",
          `${worker.processes[0].id} is ready. Review scheduler placement before moving scheduled work.`,
          {
            facts: { Resource: resource },
            links: [go("Scheduler placement", "runtime-schedules")],
          },
        );
      },
      { rowOnly: true, disabled: off },
    ),
    action(
      "runtime-worker-configure",
      "Configure worker pool",
      "Apply replica limits and read the graceful drain and throughput sample.",
      [
        choose(),
        ...settings(ready[0]),
        number(
          "concurrency",
          "Horizon jobs per process",
          ready[0].processes.find((p) => p.kind === "horizon")?.concurrency ??
            4,
          1,
          32,
        ),
        number("drain", "Graceful drain (seconds)", 60, 10, 300),
      ],
      (v) => {
        requireRunning(ctx);
        const worker = find(ready, v.worker, "worker pool");
        const horizon = worker.processes.find((p) => p.kind === "horizon");
        ensure(
          horizon,
          "Choose a pool with a Horizon process. Other processes have their own settings.",
          409,
        );
        const settings = workerSettings(v);
        ensure(
          (!settings.sleep && settings.min >= 1) ||
            ![scheduler.target, pendingOwner].includes(worker.id),
          "Move the framework scheduler before allowing its pool to sleep.",
          409,
        );
        integer(v.concurrency, 1, 32, "Horizon concurrency");
        integer(v.drain, 10, 300, "Graceful drain");
        const resource = target(ctx, "workerPools", worker.id);
        const failure = checkedOutcome(v.outcome, resource);
        if (failure) return failure;
        Object.assign(worker, settings);
        Object.assign(horizon, { concurrency: v.concurrency, drain: v.drain });
        worker.lastDrain = {
          status: "Gracefully drained",
          graceSeconds: v.drain,
          jobsPerMinute: worker.min * horizon.count * v.concurrency * 3,
        };
        return result(
          "Worker pool updated",
          "The fixture drained active jobs before starting the updated Horizon process.",
          {
            facts: {
              Resource: resource,
              "Graceful drain": `${v.drain}s grace`,
              "Sample jobs / minute": String(worker.lastDrain.jobsPerMinute),
              Replicas: `${worker.min}–${worker.max}`,
            },
          },
        );
      },
      {
        rowOnly: true,
        disabled: off,
        preview: (v) => ({
          target: target(ctx, "workerPools", v.worker),
          summary:
            "Restart Horizon with the new concurrency after active jobs drain.",
          warnings: ["Changes may temporarily reduce queue throughput."],
        }),
      },
    ),
    action(
      "runtime-worker-add-process",
      "Add background process",
      "Choose an approved long-running process for the selected pool.",
      [
        choose(),
        text("name", "Process name"),
        select("kind", "Process type", workerTypes),
        select(
          "queue",
          "Managed queue",
          choices(
            state.queues.filter(
              (q) => q.status !== "Submitted" || q.type === "FIFO",
            ),
          ),
          "default",
          { when: { key: "kind", value: "queue" } },
        ),
        select(
          "connection",
          "Queue connection",
          ["Managed queue"],
          "Managed queue",
          { when: { key: "kind", value: "queue" } },
        ),
        ...[
          ["backoff", "Backoff (seconds)", 30, 0, 600],
          ["sleep", "Sleep (seconds)", 3, 0, 60],
          ["rest", "Rest after each job (seconds)", 0, 0, 60],
          ["timeout", "Job timeout (seconds)", 90, 10, 900],
          ["tries", "Maximum attempts", 3, 1, 10],
        ].map(([key, label, value, min, max]) =>
          number(key, label, value, min, max, {
            when: { key: "kind", value: "queue" },
          }),
        ),
        number("count", "Process count", 1, 1, 8),
        number("drain", "Graceful drain (seconds)", 60, 10, 300),
        number("concurrency", "Horizon jobs per process", 4, 1, 32, {
          when: { key: "kind", value: "horizon" },
        }),
      ],
      (v) => {
        requireRunning(ctx);
        const worker = find(ready, v.worker, "worker pool");
        ensure(
          slug(v.name),
          "Use a lowercase process name with 3–40 letters, digits or hyphens.",
        );
        ensure(
          !worker.processes.some((process) => process.id === v.name),
          "This process name already exists in the pool.",
          409,
        );
        ensure(
          worker.processes.length < 12,
          "This worker pool has reached its sandbox process limit.",
          409,
        );
        integer(v.count, 1, 8, "Process count");
        integer(v.drain, 10, 300, "Graceful drain");
        const process = {
          id: v.name,
          kind: v.kind,
          status: "Ready",
          count: v.count,
          drain: v.drain,
          restarts: 0,
        };
        if (v.kind === "queue") {
          find(
            state.queues.filter(
              (q) =>
                q.status !== "Submitted" ||
                (q.type === "FIFO" && q.target === worker.id),
            ),
            v.queue,
            "managed queue available to this pool",
          );
          integer(v.backoff, 0, 600, "Backoff");
          integer(v.sleep, 0, 60, "Sleep");
          integer(v.rest, 0, 60, "Rest");
          integer(v.timeout, 10, 900, "Timeout");
          integer(v.tries, 1, 10, "Maximum attempts");
          Object.assign(process, {
            queue: v.queue,
            connection: v.connection,
            backoff: v.backoff,
            sleep: v.sleep,
            rest: v.rest,
            timeout: v.timeout,
            tries: v.tries,
          });
        } else if (v.kind === "horizon") {
          integer(v.concurrency, 1, 32, "Horizon concurrency");
          process.concurrency = v.concurrency;
        }
        worker.processes.push(process);
        return result(
          "Background process started",
          `${v.count} process slots were assigned to ${v.name} in ${worker.id}.`,
          {
            facts: { Process: processLabels[v.kind], Pool: worker.id },
            links: [go("View logs", "logs")],
          },
        );
      },
      { rowOnly: true, disabled: off },
    ),
    action(
      "runtime-worker-process-history",
      "Inspect background process",
      "Read process startup, drain and recent restart details.",
      [select("process", "Background process", choices(names, "label"))],
      (v) => {
        const [worker, process] = getProcess(v.process);
        return inspect(
          "Background process observed",
          isRunning(ctx)
            ? (process.lastLog ?? "Fixture process startup succeeded.")
            : "Environment suspended. Showing the last process configuration.",
          {
            facts: {
              Process: processLabels[process.kind],
              Resource: target(ctx, "workerPools", worker.id),
              Restarts: String(process.restarts),
              "Drain grace": `${process.drain}s`,
            },
            links: [go("View logs", "logs")],
          },
        );
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-worker-restart",
      "Restart background process",
      "Drain this process and confirm fixture workers return.",
      [
        select("process", "Background process", choices(names, "label")),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        const [worker, process] = getProcess(v.process);
        const failure = checkedOutcome(
          v.outcome,
          target(ctx, "workerPools", worker.id),
        );
        if (failure) return failure;
        process.status = "Ready";
        process.restarts++;
        process.lastLog = `Restart ${process.restarts}: graceful drain completed, ${process.count} process slots ready.`;
        return result("Background process restarted", process.lastLog, {
          facts: { Process: v.process, Restarts: String(process.restarts) },
        });
      },
      { rowOnly: true, disabled: off },
    ),
  ];
  return {
    id: "runtime-workers",
    group: "Runtime",
    title: "Worker pools",
    description: "Manage background compute and approved Laravel processes.",
    facts: scopeFacts(ctx),
    links: [
      go("Workloads", "workloads"),
      go("Managed queues", "runtime-queues"),
      go("Scheduler placement", "runtime-schedules"),
    ],
    sections: [
      section(
        "Worker pools",
        workers.map((worker) =>
          row(
            worker.id,
            {
              Pool: worker.id,
              Compute: `${worker.cpu} vCPU · ${worker.memory} MiB`,
              Replicas: `${worker.min}–${worker.max}`,
              "Sleep policy": worker.sleep ? "Sleep with app" : "Always on",
            },
            {
              status:
                worker.status === "Submitted" || isRunning(ctx)
                  ? worker.status
                  : "Suspended",
              details: {
                resource: target(ctx, "workerPools", worker.id),
                lastDrain: worker.lastDrain,
                scheduler:
                  scheduler.target === worker.id ? "Assigned" : "Unassigned",
              },
              links: !canWrite(ctx)
                ? []
                : worker.status === "Submitted"
                  ? [
                      launch("Reconcile pool", "runtime-worker-reconcile", {
                        worker: worker.id,
                      }),
                    ]
                  : [
                      ...(worker.processes.some((p) => p.kind === "horizon")
                        ? [
                            launch(
                              "Configure Horizon",
                              "runtime-worker-configure",
                              {
                                worker: worker.id,
                                cpu: String(worker.cpu),
                                memory: String(worker.memory),
                                min: worker.min,
                                max: worker.max,
                                sleep: worker.sleep,
                                concurrency: worker.processes.find(
                                  (p) => p.kind === "horizon",
                                ).concurrency,
                                drain: worker.processes.find(
                                  (p) => p.kind === "horizon",
                                ).drain,
                              },
                            ),
                          ]
                        : []),
                      launch("Add process", "runtime-worker-add-process", {
                        worker: worker.id,
                      }),
                    ],
            },
          ),
        ),
      ),
      section(
        "Background processes",
        ready.flatMap((worker) =>
          worker.processes.map((process) => {
            const id = worker.id + "/" + process.id;
            return row(
              id,
              {
                Process: process.id,
                Pool: worker.id,
                Type: processLabels[process.kind],
                Slots: String(process.count),
              },
              {
                status: isRunning(ctx) ? process.status : "Suspended",
                details: process,
                links: [
                  launch("Inspect process", "runtime-worker-process-history", {
                    process: id,
                  }),
                  ...(canWrite(ctx)
                    ? [
                        launch("Restart process", "runtime-worker-restart", {
                          process: id,
                        }),
                      ]
                    : []),
                ],
              },
            );
          }),
        ),
        { empty: "No background processes are ready." },
      ),
    ],
    actions,
  };
}
