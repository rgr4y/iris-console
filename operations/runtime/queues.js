import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  now,
  number,
  option,
  result,
  row,
  section,
  select,
  slug,
  text,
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

const controls = (q) => [
  select(
    "memory",
    "Worker memory (MiB)",
    ["512", "1024", "2048", "4096"],
    String(q.memory),
  ),
  number("attempts", "Maximum attempts", q.attempts, 1, 10),
  number("timeout", "Job timeout (seconds)", q.timeout, 10, 900),
  number("backoff", "Retry backoff (seconds)", q.backoff, 0, 600),
  ...replicaFields(q.min, q.max),
];

function queueConfig(v) {
  bounds(v.min, v.max);
  integer(v.attempts, 1, 10, "Maximum attempts");
  integer(v.timeout, 10, 900, "Job timeout");
  integer(v.backoff, 0, 600, "Retry backoff");
  return {
    memory: Number(v.memory),
    attempts: v.attempts,
    timeout: v.timeout,
    backoff: v.backoff,
    min: v.min,
    max: v.max,
  };
}

export function suspendQueues(queues, stoppedAt) {
  for (const queue of queues) {
    let interruptedRetries = 0;
    for (const job of queue.failures) {
      const attempt = job.history.at(-1);
      if (job.status !== "Retry in progress" || attempt?.status !== "Running")
        continue;
      attempt.status = "Interrupted";
      attempt.finishedAt = stoppedAt;
      attempt.error = "Environment suspended during the retry.";
      job.status = "Failed";
      job.error = attempt.error;
      interruptedRetries++;
    }
    queue.waiting += Math.max(0, queue.active - interruptedRetries);
    queue.active = 0;
  }
}

const processReady = (status) => status === "Ready" || status === "Running";

function hasFifoReceiver(pool, queueName) {
  return (
    processReady(pool?.status) &&
    pool.processes.some(
      (process) =>
        processReady(process.status) &&
        process.count > 0 &&
        (process.kind === "horizon" ||
          (process.kind === "queue" &&
            process.connection === "Managed queue" &&
            (!queueName || process.queue === queueName))),
    )
  );
}

function receiverRecovery(pool, queueName) {
  return `Start a ready FIFO consumer in ${pool}. Restore that pool or add a Laravel queue worker bound to ${queueName}. Keep the existing queue and its waiting messages.`;
}

export function queueView(ctx, state) {
  const { queues } = state;
  const active = queues.filter((q) => q.status !== "Submitted");
  const submitted = queues.filter((q) => q.status === "Submitted");
  const selectQueue = (items = active) =>
    select("queue", "Managed queue", choices(items));
  const failJobs = queues.flatMap((q) =>
    q.failures.map((job) => ({ ...job, label: `${q.id} · ${job.id}` })),
  );
  const selectJob = (items = failJobs) =>
    select("job", "Queue job", choices(items, "label"));
  const getJob = (id) => {
    const queue = queues.find((q) => q.failures.some((j) => j.id === id));
    ensure(queue, "Choose a queue job in this environment.", 404);
    return [queue, find(queue.failures, id, "queue job")];
  };
  const resource = (q) => target(ctx, "managedQueues", q);
  const off = runningOnly(ctx);
  const receiver = (id) => state.workers.find((pool) => pool.id === id);
  const canRoute = (queue) =>
    queue.type !== "FIFO" || hasFifoReceiver(receiver(queue.target), queue.id);
  const requireReceiver = (queue) =>
    ensure(canRoute(queue), receiverRecovery(queue.target, queue.id), 409);

  const actions = [
    action(
      "runtime-queue-create",
      "Add managed queue",
      "Submit a Standard or FIFO queue for an existing worker pool.",
      [
        text("name", "Queue name"),
        select("type", "Delivery type", ["Standard", "FIFO"]),
        select(
          "worker",
          "Receiving worker pool",
          choices(state.workers.filter((w) => w.status !== "Submitted")),
        ),
        ...controls(active[0]),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        ensure(
          slug(v.name),
          "Use a lowercase queue name with 3–40 letters, digits or hyphens.",
        );
        ensure(
          !queues.some((q) => q.id === v.name),
          "This queue already exists.",
          409,
        );
        ensure(
          queues.length < 16,
          "This environment has reached its sandbox queue limit.",
          409,
        );
        const config = queueConfig(v);
        if (v.type === "FIFO") {
          ensure(
            hasFifoReceiver(receiver(v.worker)),
            receiverRecovery(v.worker, v.name),
            409,
          );
        } else {
          find(
            state.workers.filter((w) => w.status !== "Submitted"),
            v.worker,
            "ready receiving worker pool",
          );
        }
        const failure = checkedOutcome(v.outcome, resource(v.name));
        if (failure) return failure;
        queues.push({
          id: v.name,
          type: v.type,
          target: v.worker,
          ...config,
          status: "Submitted",
          waiting: 0,
          active: 0,
          paused: false,
          completed: 0,
          failures: [],
        });
        return result(
          "Queue submitted",
          "Reconcile the submission to verify routing to the selected worker pool.",
          {
            status: "pending",
            facts: { Queue: resource(v.name), Receiver: v.worker },
            links: [
              launch("Reconcile queue", "runtime-queue-reconcile", {
                queue: v.name,
              }),
            ],
          },
        );
      },
      {
        disabled: off,
        preview: (v) => ({
          target: resource(v.name),
          changes: { Receiver: target(ctx, "workerPools", v.worker) },
        }),
      },
    ),
    action(
      "runtime-queue-reconcile",
      "Reconcile queue provisioning",
      "Read whether the queue and receiving pool are active.",
      [selectQueue(submitted), variants()],
      (v) => {
        requireRunning(ctx);
        const queue = find(submitted, v.queue, "submitted managed queue");
        const failure = checkedOutcome(v.outcome, resource(queue.id));
        if (failure) return failure;
        requireReceiver(queue);
        if (queue.type !== "FIFO") {
          find(
            state.workers.filter((w) => w.status !== "Submitted"),
            queue.target,
            "ready receiving worker pool",
          );
        }
        queue.status = "Ready";
        return result(
          "Managed queue ready",
          `${queue.type} messages will be routed to ${queue.target}. ${queue.waiting === 0 ? "The new queue is empty." : `Waiting messages: ${queue.waiting}.`}`,
          {
            facts: {
              Queue: resource(queue.id),
              Waiting: String(queue.waiting),
              Receiver: queue.target,
            },
          },
        );
      },
      { rowOnly: true, disabled: off },
    ),
    action(
      "runtime-queue-limits",
      "Set queue worker limits",
      "Review backlog and autoscaling before applying the worker limits.",
      [selectQueue(), ...controls(active[0]), variants()],
      (v) => {
        requireRunning(ctx);
        const queue = find(active, v.queue, "managed queue");
        const config = queueConfig(v);
        const failure = checkedOutcome(v.outcome, resource(queue.id));
        if (failure) return failure;
        Object.assign(queue, config);
        return result(
          "Queue limits verified",
          `${queue.waiting} waiting and ${queue.active} in flight. Limits were read back from the fixture.`,
          {
            facts: {
              Queue: resource(queue.id),
              Scaling: `${queue.min}–${queue.max}`,
              Memory: `${queue.memory} MiB`,
              Load: loadState(queue),
            },
          },
        );
      },
      {
        rowOnly: true,
        disabled: off,
        preview: (v) => {
          const queue = find(active, v.queue, "managed queue");
          return {
            target: resource(queue.id),
            changes: {
              "Queue name and type": `${queue.id} · ${queue.type}`,
              Waiting: String(queue.waiting),
              "In flight": String(queue.active),
              Autoscaling: `${queue.min}–${queue.max} → ${v.min}–${v.max}`,
            },
          };
        },
      },
    ),
    ...[true, false].map((pause) =>
      action(
        pause ? "runtime-queue-pause" : "runtime-queue-resume",
        pause ? "Pause queue intake" : "Resume queue intake",
        pause
          ? "Stop taking waiting jobs and allow in-flight jobs to finish."
          : "Allow workers to take waiting jobs again.",
        [selectQueue(active.filter((q) => q.paused !== pause)), variants()],
        (v) => {
          requireRunning(ctx);
          const queue = find(active, v.queue, "managed queue");
          ensure(
            queue.paused !== pause,
            pause
              ? "Queue intake is already paused."
              : "Queue intake is already running.",
            409,
          );
          const failure = checkedOutcome(v.outcome, resource(queue.id));
          if (failure) return failure;
          if (!pause) requireReceiver(queue);
          queue.paused = pause;
          return result(
            pause ? "Queue intake paused" : "Queue intake resumed",
            `${queue.waiting} waiting and ${queue.active} in flight. In-flight jobs retain their current attempts.`,
            {
              facts: {
                Queue: resource(queue.id),
                "Intake state": pause ? "Paused" : "Active",
              },
            },
          );
        },
        {
          rowOnly: true,
          disabled: off,
          preview: (v) => {
            const queue = find(active, v.queue, "managed queue");
            return {
              target: resource(queue.id),
              changes: {
                Intake: pause ? "Active → Paused" : "Paused → Active",
                Waiting: String(queue.waiting),
                "In flight": String(queue.active),
              },
            };
          },
        },
      ),
    ),
    action(
      "runtime-queue-purge",
      "Purge waiting jobs",
      "Remove all waiting jobs from the selected queue.",
      [
        selectQueue(active.filter((q) => q.waiting > 0)),
        text("confirm", "Type the queue name"),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        const queue = find(active, v.queue, "managed queue");
        ensure(v.confirm === queue.id, "Type the exact queue name.");
        ensure(queue.waiting > 0, "The queue has no waiting jobs.", 409);
        const failure = checkedOutcome(v.outcome, resource(queue.id));
        if (failure) return failure;
        const purged = queue.waiting;
        queue.waiting = 0;
        return result(
          "Waiting jobs purged",
          `${purged} waiting jobs removed. ${queue.active} in-flight jobs are still tracked.`,
          {
            facts: {
              Queue: resource(queue.id),
              Waiting: String(queue.waiting),
              "In flight": String(queue.active),
            },
          },
        );
      },
      {
        roles: admin,
        destructive: true,
        rowOnly: true,
        disabled: off,
        preview: (v) => {
          const queue = find(active, v.queue, "managed queue");
          return {
            target: resource(queue.id),
            changes: {
              Waiting: `${queue.waiting} → 0`,
              "In flight": String(queue.active),
              "Required role": "Administrator",
            },
            warnings: ["Purged waiting jobs cannot be recovered."],
          };
        },
      },
    ),
    action(
      "runtime-queue-job-inspect",
      "Inspect queue job",
      "Review safe error details and the retry attempt history.",
      [selectJob()],
      (v) => {
        const [queue, job] = getJob(v.job);
        return inspect(
          "Queue job details",
          job.error || "The most recent attempt completed.",
          {
            facts: {
              Job: job.id,
              Queue: resource(queue.id),
              Task: job.task,
              Started: job.startedAt,
              "Initial failure": job.failedAt,
              "Initial runtime": `${job.elapsed}s`,
              Attempts: String(job.attempts),
              Status: job.status,
            },
            sections: [
              section(
                "Retry attempts",
                job.history.map((attempt) =>
                  row(
                    attempt.id,
                    {
                      Attempt: attempt.id,
                      Started: attempt.startedAt,
                      State: attempt.status,
                    },
                    { details: attempt },
                  ),
                ),
                { empty: "This job has no retry attempts." },
              ),
            ],
          },
        );
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-queue-job-retry",
      "Retry failed queue job",
      "Create a new attempt with an identity linked to the failed job.",
      [selectJob(failJobs.filter((j) => j.status === "Failed")), variants()],
      (v) => {
        requireRunning(ctx);
        const [queue, job] = getJob(v.job);
        requireReceiver(queue);
        ensure(
          !queue.paused,
          "Resume queue intake before retrying a job.",
          409,
        );
        ensure(
          job.status === "Failed",
          "This job already has an outstanding retry or has recovered.",
          409,
        );
        ensure(
          job.history.length < 20,
          "The sandbox retry history is full.",
          409,
        );
        const failure = checkedOutcome(v.outcome, resource(queue.id));
        if (failure) return failure;
        const attempt = {
          id: `${job.id}-attempt-${++job.attempts}`,
          status: "Running",
          startedAt: now(),
        };
        job.status = "Retry in progress";
        job.history.push(attempt);
        queue.active++;
        return result(
          "Queue retry in progress",
          "Reconcile the attempt to read back its result.",
          {
            status: "pending",
            facts: { Job: job.id, Attempt: attempt.id },
            links: [
              launch("Reconcile attempt", "runtime-queue-job-reconcile", {
                job: job.id,
              }),
            ],
          },
        );
      },
      {
        rowOnly: true,
        disabled: off,
        preview: (v) => {
          const [queue, job] = getJob(v.job);
          return {
            target: resource(queue.id) + "/jobs/" + job.id,
            changes: {
              Attempt: String(job.attempts + 1),
              "Queue intake": queue.paused ? "Paused" : "Active",
            },
          };
        },
      },
    ),
    action(
      "runtime-queue-job-reconcile",
      "Reconcile queue retry",
      "Read back the current attempt and its final result.",
      [
        selectJob(failJobs.filter((j) => j.status === "Retry in progress")),
        select("outcome", "Attempt outcome", [
          option("ok", "Succeeded"),
          option("failed", "Failed again"),
          option("unknown", "Still unconfirmed"),
        ]),
      ],
      (v) => {
        requireRunning(ctx);
        const [queue, job] = getJob(v.job);
        const attempt = job.history.at(-1);
        ensure(
          job.status === "Retry in progress" && attempt?.status === "Running",
          "This job has no in-flight retry.",
          409,
        );
        if (v.outcome === "unknown")
          return checkedOutcome("unknown", attempt.id);
        queue.active--;
        attempt.finishedAt = now();
        if (v.outcome === "ok") {
          attempt.status = "Succeeded";
          job.status = "Recovered";
          queue.completed++;
        } else {
          attempt.status = job.status = "Failed";
          attempt.error = "The fixture index remained busy.";
          job.error = attempt.error;
        }
        return result(
          v.outcome === "ok" ? "Queue job recovered" : "Queue job failed again",
          v.outcome === "ok"
            ? "The new attempt completed and the queue recorded it."
            : "The completed attempt recorded a failure and the job remains eligible for another retry.",
          {
            facts: {
              Job: job.id,
              Attempt: attempt.id,
              Outcome: attempt.status,
            },
          },
        );
      },
      { rowOnly: true, disabled: off },
    ),
    action(
      "runtime-queue-job-delete",
      "Remove failed job record",
      "Delete a single failed job record and its recorded attempts.",
      [
        selectJob(failJobs.filter((j) => j.status === "Failed")),
        text("confirm", "Type the failed job ID"),
      ],
      (v) => {
        requireRunning(ctx);
        const [queue, job] = getJob(v.job);
        ensure(
          job.status === "Failed",
          "Only failed jobs with no active retry can be removed.",
          409,
        );
        ensure(v.confirm === job.id, "Type the exact failed job ID.");
        queue.failures.splice(queue.failures.indexOf(job), 1);
        return result(
          "Failed record removed",
          "The selected record was removed from the queue's failure history.",
          { facts: { Queue: resource(queue.id), Job: job.id } },
        );
      },
      { roles: admin, destructive: true, rowOnly: true, disabled: off },
    ),
  ];

  return {
    id: "runtime-queues",
    group: "Runtime",
    title: "Managed queues",
    description: "Inspect queue pressure, worker limits and failed jobs.",
    facts: scopeFacts(ctx),
    links: [
      go("Workloads", "workloads"),
      go("Worker pools", "runtime-workers"),
      go("Capacity schedules", "runtime-schedules"),
    ],
    sections: [
      section(
        "Queue backlog",
        queues.map((q) =>
          row(
            q.id,
            {
              Queue: q.id,
              Type: q.type,
              Waiting: String(q.waiting),
              "In flight": String(q.active),
            },
            {
              status:
                q.status === "Submitted"
                  ? "Submitted"
                  : !isRunning(ctx)
                    ? "Suspended"
                    : !canRoute(q)
                      ? "Receiver unavailable"
                      : q.paused
                        ? "Paused"
                        : loadState(q),
              details: {
                resource: resource(q.id),
                receiver: q.target,
                ...(!canRoute(q) && {
                  receiverRecovery: receiverRecovery(q.target, q.id),
                }),
                autoscaling: `${q.min}–${q.max}`,
                completed: q.completed,
                memoryMiB: q.memory,
                maxAttempts: q.attempts,
                timeoutSeconds: q.timeout,
                backoffSeconds: q.backoff,
              },
              links: !canWrite(ctx)
                ? []
                : q.status === "Submitted"
                  ? [
                      launch("Reconcile queue", "runtime-queue-reconcile", {
                        queue: q.id,
                      }),
                    ]
                  : [
                      launch("Worker limits", "runtime-queue-limits", {
                        queue: q.id,
                        memory: String(q.memory),
                        attempts: q.attempts,
                        timeout: q.timeout,
                        backoff: q.backoff,
                        min: q.min,
                        max: q.max,
                      }),
                      launch(
                        q.paused ? "Resume intake" : "Pause intake",
                        q.paused
                          ? "runtime-queue-resume"
                          : "runtime-queue-pause",
                        { queue: q.id },
                      ),
                      ...(ctx.role === "admin" && q.waiting
                        ? [
                            launch(
                              "Purge waiting jobs",
                              "runtime-queue-purge",
                              { queue: q.id },
                            ),
                          ]
                        : []),
                    ],
            },
          ),
        ),
      ),
      section(
        "Failed jobs and recovery",
        failJobs.map((job) =>
          row(
            job.id,
            {
              Job: job.id,
              Task: job.task,
              Attempts: String(job.attempts),
              State: job.status,
            },
            {
              links: [
                launch("View job", "runtime-queue-job-inspect", {
                  job: job.id,
                }),
                ...(!off && canWrite(ctx) && job.status === "Failed"
                  ? [
                      launch("Retry job", "runtime-queue-job-retry", {
                        job: job.id,
                      }),
                    ]
                  : []),
                ...(!off && canWrite(ctx) && job.status === "Retry in progress"
                  ? [
                      launch(
                        "Reconcile attempt",
                        "runtime-queue-job-reconcile",
                        { job: job.id },
                      ),
                    ]
                  : []),
                ...(!off && ctx.role === "admin" && job.status === "Failed"
                  ? [
                      launch(
                        "Remove failed record",
                        "runtime-queue-job-delete",
                        { job: job.id },
                      ),
                    ]
                  : []),
              ],
            },
          ),
        ),
        { empty: "No failed jobs are recorded for this environment." },
      ),
    ],
    actions,
  };
}

function loadState(queue) {
  if (queue.waiting === 0 && queue.active === 0) return "Empty";
  return queue.waiting > queue.max * 20 ? "Saturated" : "Processing";
}
