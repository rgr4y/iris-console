import {
  action,
  admin,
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
  hasDeployment,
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
import {
  capacityWinner,
  fromLocal,
  nextDaily,
  nextWindow,
  utc,
  windowAt,
  zones,
} from "./time.js";
import { deployedWeb } from "./web.js";

const day = 86_400_000;
const regular = [option("once", "One time"), option("weekly", "Weekly")];
const timeFields = (date, time, zone) => [
  { key: "date", label: "Local date", kind: "date", value: date },
  { key: "time", label: "Local time", kind: "time", value: time },
  select("timezone", "Timezone", zones, zone),
];

export function schedulerOwner(ctx, state) {
  const applied = state.scheduler.changes?.findLast((change) =>
    ctx.state.applied.includes(change.marker),
  );
  return (
    applied ?? { target: state.scheduler.active, wake: state.scheduler.wake }
  );
}

export function scheduleView(ctx, state) {
  const { scope } = ctx;
  const clock = state.clock;
  const defaultDate = new Date(clock + day).toISOString().slice(0, 10);
  const { schedules, scheduler, overrides } = state;
  const workers = state.workers.filter(
    (worker) => worker.status !== "Submitted",
  );
  const queues = state.queues.filter((queue) => queue.status !== "Submitted");
  const blocked = runningOnly(ctx);
  const current = schedulerOwner(ctx, state);
  const pending = scheduler.changes?.findLast((change) =>
    ctx.state.pending.includes(change.marker),
  );
  const web = deployedWeb(ctx, state);
  const targets = [
    {
      id: "web",
      label: "Web service",
      resource: scope.resource,
      baseline: web.capacity,
    },
    ...workers.map((worker) => ({
      id: "worker/" + worker.id,
      label: "Worker pool · " + worker.id,
      resource: target(ctx, "workerPools", worker.id),
      baseline: worker,
    })),
    ...queues.map((queue) => ({
      id: "queue/" + queue.id,
      label: "Managed queue · " + queue.id,
      resource: target(ctx, "managedQueues", queue.id),
      baseline: queue,
    })),
  ];
  const schedulerEligible = (owner, instant) => {
    if (owner.target === "off") return false;
    const isWeb = owner.target === "web";
    if (isWeb && owner.wake) return true;
    const compute = targets.find((target) =>
      target.id === (isWeb ? "web" : "worker/" + owner.target),
    );
    if (!compute || compute.baseline.sleep) return false;

    // Placement must stay suitable after temporary capacity returns to baseline.
    const winner = instant === undefined
      ? undefined
      : capacityWinner(overrides, compute.id, instant);
    return (winner ?? compute.baseline).min >= 1;
  };
  const framework = scheduler.history ?? [];
  const allRuns = () => [
    ...schedules.flatMap((schedule) =>
      schedule.runs.map((run) => ({
        ...run,
        label: `${schedule.id} · ${run.id}`,
      })),
    ),
    ...framework.map((run) => ({
      ...run,
      label: `Laravel scheduler · ${run.id}`,
    })),
  ];
  const inspectRun = (id) => {
    for (const schedule of schedules) {
      const run = schedule.runs.find((r) => r.id === id);
      if (run) return run;
    }
    return find(scheduler.history ?? [], id, "scheduled run");
  };
  const makeRun = (id, due, workload, list, eligible) => {
    const duplicate = list.some((run) => run.due === due);
    if (duplicate) return;
    const alreadyRunning = list.some((run) => run.status === "Running");
    list.unshift({
      id: `${id}-${++state.serial}`,
      due,
      workload,
      status:
        !isRunning(ctx) || !hasDeployment(ctx)
          ? "Missed"
          : !eligible
            ? "Missed"
            : alreadyRunning
              ? "Skipped"
              : "Running",
      reason: !isRunning(ctx)
        ? "Environment suspended"
        : !hasDeployment(ctx)
          ? "Environment awaiting its first deployment"
          : !eligible
            ? "Compute could not wake"
            : alreadyRunning
              ? "A prior execution is still active"
              : "Execution submitted",
    });
    list.length = Math.min(list.length, 40);
  };
  const configureFields = [
    select("schedule", "Recurring task", choices(schedules)),
    select("timezone", "Timezone", zones, schedules[0].timezone),
    {
      key: "time",
      label: "Run daily at",
      kind: "time",
      value: schedules[0].time,
    },
    toggle("enabled", "Enable recurring task", schedules[0].enabled),
    variants(),
  ];
  const actions = [
    action(
      "runtime-schedule-configure",
      "Configure recurring task",
      "Set a daily cadence, timezone and whether the dashboard task is enabled.",
      configureFields,
      (v) => {
        requireRunning(ctx);
        const schedule = find(schedules, v.schedule, "recurring task");
        const failure = checkedOutcome(v.outcome, scope.resource);
        if (failure) return failure;
        Object.assign(schedule, {
          timezone: v.timezone,
          time: v.time,
          enabled: v.enabled,
        });
        return result(
          v.enabled ? "Recurring task enabled" : "Recurring task disabled",
          v.enabled
            ? `Next run is ${utc(nextDaily(clock, schedule.time, schedule.timezone))}. If an earlier execution is active, the next run is skipped.`
            : "Future runs are disabled. Active executions remain in the run history.",
          {
            facts: {
              Task: schedule.task,
              Timezone: schedule.timezone,
              "Overlap policy": "Skip if active",
            },
          },
        );
      },
      {
        disabled: blocked,
        rowOnly: true,
        preview: (v) => ({
          changes: {
            "Next run": v.enabled
              ? utc(nextDaily(clock, v.time, v.timezone))
              : "Disabled",
            "Overlap policy": "Skip if active",
          },
          warnings: [
            "A missing local time is skipped during the spring clock change. A repeated local time runs once.",
          ],
        }),
      },
    ),
    action(
      "runtime-scheduler-placement",
      "Stage framework scheduler placement",
      "Choose one owner for Laravel scheduled work and review whether its compute can wake.",
      [
        select(
          "owner",
          "Framework scheduler owner",
          [
            option("off", "Disabled"),
            option("web", "Web service"),
            ...choices(workers),
          ],
          pending?.target ?? current.target,
        ),
        toggle(
          "wake",
          "Wake web compute for scheduler ticks",
          pending?.wake ?? current.wake,
          { when: { key: "owner", value: "web" } },
        ),
      ],
      (v) => {
        requireRunning(ctx);
        const owner = {
          target: v.owner,
          wake: v.owner === "web" && v.wake === true,
        };
        ensure(
          owner.target === "off" || schedulerEligible(owner),
          "The selected compute cannot reliably wake. Choose an always-on pool or enable web wake.",
          409,
        );
        if (pending) {
          ctx.state.pending.splice(
            ctx.state.pending.indexOf(pending.marker),
            1,
          );
          scheduler.changes.splice(scheduler.changes.indexOf(pending), 1);
        }
        const marker = `Runtime · Framework scheduler #${++state.serial}`;
        (scheduler.changes ??= []).push({ ...owner, marker });
        ctx.state.pending.push(marker);
        return result(
          "Framework scheduler placement staged",
          "Deploy the change before expecting scheduled work to move. The previous owner remains active until deployment.",
          {
            facts: {
              "Current owner": current.target,
              "Staged owner": owner.target,
            },
            links: [go("Review deployment", "deployments")],
          },
        );
      },
      {
        roles: admin,
        disabled: blocked,
        preview: (v) => ({
          changes: {
            "Framework scheduler": `${current.target} → ${v.owner}`,
            "Applies after": "Successful deployment",
          },
          warnings: [
            "The framework scheduler owns Laravel tasks independently of dashboard-maintained recurring tasks.",
          ],
        }),
      },
    ),
    action(
      "runtime-scheduler-eligibility",
      "Inspect scheduler eligibility",
      "Review whether the deployed scheduler can run when its compute sleeps.",
      [],
      () =>
        inspect(
          "Scheduler eligibility reviewed",
          schedulerEligible(current, clock)
            ? "The deployed owner can receive a scheduled tick."
            : "The deployed owner cannot receive a scheduled tick with its current sleep policy.",
          {
            facts: {
              Owner: current.target,
              "Web periodic wake": current.wake ? "Enabled" : "Disabled",
              "Effective eligibility": !isRunning(ctx)
                ? "Environment suspended"
                : !hasDeployment(ctx)
                  ? "Awaiting first deployment"
                  : schedulerEligible(current, clock)
                    ? "Eligible"
                    : "Unavailable",
              "Staged owner": pending?.target ?? "No staged change",
            },
          },
        ),
      read,
    ),
    action(
      "runtime-schedule-run-inspect",
      "Inspect scheduled execution",
      "Read the scheduled time, status and reason.",
      [select("run", "Scheduled execution", choices(allRuns(), "label"))],
      (v) => {
        const run = inspectRun(v.run);
        return inspect("Scheduled execution observed", run.reason, {
          facts: {
            Execution: run.id,
            Task: run.workload,
            Due: utc(run.due),
            Status: run.status,
          },
        });
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-schedule-run-reconcile",
      "Reconcile scheduled execution",
      "Read the final state of a submitted scheduled task.",
      [
        select(
          "run",
          "Scheduled execution",
          choices(
            allRuns().filter((r) => r.status === "Running"),
            "label",
          ),
        ),
        select("outcome", "Sandbox observation", [
          option("ok", "Succeeded"),
          option("failed", "Task failed"),
          option("unknown", "Completion unconfirmed"),
        ]),
      ],
      (v) => {
        requireRunning(ctx);
        const run = inspectRun(v.run);
        ensure(
          run.status === "Running",
          "This execution has already settled.",
          409,
        );
        if (v.outcome === "unknown") return checkedOutcome("unknown", run.id);
        run.status = v.outcome === "ok" ? "Succeeded" : "Failed";
        run.reason =
          v.outcome === "ok"
            ? "The fixture task finished successfully."
            : "The fixture task reported a dependency failure.";
        return result("Scheduled execution reconciled", run.reason, {
          facts: { Execution: run.id, Status: run.status },
        });
      },
      { rowOnly: true, disabled: blocked },
    ),
    action(
      "runtime-capacity-create",
      "Schedule temporary capacity",
      "Set one-time or weekly replica limits and resource targets for web, worker pools or managed queues.",
      [
        text("name", "Capacity schedule name"),
        select("target", "Compute target", choices(targets, "label")),
        select("kind", "Cadence", regular),
        ...timeFields(defaultDate, "09:00", "America/Los_Angeles"),
        number("duration", "Duration (minutes)", 60, 15, 1440),
        ...replicaFields(1, 3),
        number("cpu", "CPU target (%)", 65, 25, 95),
        number("memory", "Memory target (%)", 70, 25, 95),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        const compute = find(targets, v.target, "compute target");
        ensure(
          slug(v.name),
          "Use a lowercase schedule name with 3–40 letters, digits or hyphens.",
        );
        ensure(
          !overrides.some((entry) => entry.id === v.name),
          "A capacity schedule with this name already exists.",
          409,
        );
        ensure(
          overrides.length < 24,
          "This environment has reached its sandbox schedule limit.",
          409,
        );
        bounds(v.min, v.max, compute.baseline.sleep === false ? 1 : 0);
        integer(v.duration, 15, 1440, "Duration");
        integer(v.cpu, 25, 95, "CPU target");
        integer(v.memory, 25, 95, "Memory target");
        const start = fromLocal(v.date, v.time, v.timezone);
        ensure(
          start !== null && start > clock,
          "Choose an existing local time after the sandbox clock.",
        );
        ensure(
          start <= clock + 60 * day,
          "Schedule capacity within the next 60 days.",
        );
        const stagedCache = state.web.revisions.findLast(
          (entry) =>
            entry.key === "cache" && ctx.state.pending.includes(entry.marker),
        );
        ensure(
          v.target !== "web" ||
            ![web.cache.strategy, stagedCache?.config.strategy].includes(
              "full",
            ),
          "Full Statamic static caching requires fixed web capacity.",
          409,
        );
        const failure = checkedOutcome(v.outcome, compute.resource);
        if (failure) return failure;
        const {
          target: id,
          kind,
          date,
          time,
          timezone,
          duration,
          min,
          max,
          cpu,
          memory,
        } = v;
        overrides.push({
          id: v.name,
          target: id,
          kind,
          date,
          time,
          timezone,
          duration,
          min,
          max,
          cpu,
          memory,
          start,
          end: start + duration * 60_000,
          serial: ++state.serial,
        });
        return result(
          "Capacity schedule saved",
          `The first window starts ${utc(start)}. Capacity returns to the effective baseline when no schedule is active.`,
          {
            facts: {
              Target: compute.resource,
              Baseline: `${compute.baseline.min}–${compute.baseline.max}`,
              Temporary: `${v.min}–${v.max}`,
              Timezone: v.timezone,
            },
          },
        );
      },
      {
        disabled: blocked,
        preview: (v) => {
          const compute = find(targets, v.target, "compute target");
          const start = fromLocal(v.date, v.time, v.timezone);
          ensure(start !== null, "Choose an existing local time.");
          return {
            target: compute.resource,
            changes: {
              "Schedule starts (UTC)": utc(start),
              "Replica range": `${compute.baseline.min}–${compute.baseline.max} → ${v.min}–${v.max}`,
              Precedence: "One-time first, then most recently created",
            },
            warnings: [
              "At a repeated local time the first occurrence is used. Nonexistent weekly occurrences are skipped.",
            ],
          };
        },
      },
    ),
    action(
      "runtime-capacity-remove",
      "Remove capacity schedule",
      "Stop this override and restore the next eligible policy immediately.",
      [select("override", "Capacity schedule", choices(overrides))],
      (v) => {
        requireRunning(ctx);
        const entry = find(overrides, v.override, "capacity schedule");
        overrides.splice(overrides.indexOf(entry), 1);
        const winner = capacityWinner(overrides, entry.target, clock);
        return result(
          "Capacity schedule removed",
          winner
            ? `${winner.id} now supplies the effective replica range.`
            : "The selected compute is back on its baseline settings.",
        );
      },
      { rowOnly: true, disabled: blocked, destructive: true },
    ),
    action(
      "runtime-schedule-clock",
      "Advance sandbox schedule clock",
      "Observe due runs, precedence or restoration without waiting for wall-clock time.",
      timeFields(defaultDate, "12:00", "UTC"),
      (v) => {
        const next = fromLocal(v.date, v.time, v.timezone);
        ensure(
          next !== null && next > clock,
          "Advance the clock to an existing future local time.",
        );
        ensure(
          next - clock <= 7 * day,
          "Advance the clock by at most seven days at a time.",
        );
        for (const schedule of schedules.filter((s) => s.enabled)) {
          let due = nextDaily(clock, schedule.time, schedule.timezone);
          while (due <= next) {
            makeRun(schedule.id, due, schedule.task, schedule.runs, true);
            due = nextDaily(due, schedule.time, schedule.timezone);
          }
        }
        if (current.target !== "off") {
          let due = nextDaily(clock, "03:00", "UTC");
          while (due <= next) {
            makeRun(
              "framework",
              due,
              "Laravel scheduler tick",
              (scheduler.history ??= []),
              schedulerEligible(current, due),
            );
            due = nextDaily(due, "03:00", "UTC");
          }
        }
        state.clock = next;
        return result(
          "Schedule clock advanced",
          isRunning(ctx)
            ? "Review scheduled execution time and the effective capacity policy for each workload."
            : "Scheduled runs were recorded as missed while the environment was suspended.",
          {
            facts: {
              "Observation time": utc(next),
              "Active overrides": String(
                isRunning(ctx)
                  ? targets.filter((t) => capacityWinner(overrides, t.id, next))
                      .length
                  : 0,
              ),
            },
          },
        );
      },
      { roles: admin },
    ),
  ];
  const history = allRuns();
  const effective = targets.map((compute) => {
    const winner = isRunning(ctx)
      ? capacityWinner(overrides, compute.id, clock)
      : undefined;
    const applied = winner ?? compute.baseline;
    return row(
      compute.id,
      {
        Compute: compute.label,
        Baseline: `${compute.baseline.min}–${compute.baseline.max}`,
        Effective: isRunning(ctx)
          ? `${applied.min}–${applied.max}`
          : "Suspended",
        Policy: winner?.id ?? "Baseline",
      },
      {
        details: winner
          ? {
              cpuTargetPercent: winner.cpu,
              memoryTargetPercent: winner.memory,
              expiresAt: utc(windowAt(winner, clock).end),
            }
          : undefined,
      },
    );
  });
  return {
    id: "runtime-schedules",
    group: "Runtime",
    title: "Schedules",
    description:
      "Manage Laravel scheduler placement, recurring maintenance and temporary compute capacity.",
    facts: {
      ...scopeFacts(ctx),
      "Sandbox observation time": utc(clock),
      "Framework scheduler owner": current.target,
      "Web periodic wake": current.wake ? "Enabled" : "Disabled",
      "Staged scheduler owner": pending?.target ?? "None",
    },
    links: [
      go("Workloads", "workloads"),
      go("Worker pools", "runtime-workers"),
      go("Deployment", "deployments"),
    ],
    sections: [
      section(
        "Dashboard recurring tasks",
        schedules.map((schedule) =>
          row(
            schedule.id,
            {
              Task: schedule.task,
              Cadence: `Daily ${schedule.time}`,
              Timezone: schedule.timezone,
              "Next run (UTC)": schedule.enabled
                ? utc(nextDaily(clock, schedule.time, schedule.timezone))
                : "Disabled",
            },
            {
              status: !schedule.enabled
                ? "Disabled"
                : !isRunning(ctx)
                  ? "Suspended"
                  : "Enabled",
              details: { overlap: "Skip if active" },
              links: canWrite(ctx)
                ? [
                    launch("Configure task", "runtime-schedule-configure", {
                      schedule: schedule.id,
                      timezone: schedule.timezone,
                      time: schedule.time,
                      enabled: schedule.enabled,
                    }),
                  ]
                : [],
            },
          ),
        ),
      ),
      section(
        "Scheduled execution history",
        history.map((run) =>
          row(
            run.id,
            {
              Execution: run.id,
              Task: run.workload,
              "Due (UTC)": utc(run.due),
              Status: run.status,
            },
            {
              links: [
                launch("Inspect run", "runtime-schedule-run-inspect", {
                  run: run.id,
                }),
                ...(canWrite(ctx) && run.status === "Running"
                  ? [
                      launch(
                        "Reconcile run",
                        "runtime-schedule-run-reconcile",
                        { run: run.id },
                      ),
                    ]
                  : []),
              ],
            },
          ),
        ),
        {
          empty:
            "No runs observed. Advance the sandbox schedule clock to observe the next due run.",
        },
      ),
      section(
        "Temporary capacity schedules",
        overrides.map((entry) => {
          const next = nextWindow(entry, clock);
          const active = windowAt(entry, clock);
          const currentWinner = active
            ? capacityWinner(overrides, entry.target, clock)
            : null;
          return row(
            entry.id,
            {
              Schedule: entry.id,
              Compute: find(targets, entry.target, "compute target").label,
              "Next start (UTC)": next === null ? "—" : utc(next),
              State: active
                ? !isRunning(ctx)
                  ? "Suspended"
                  : currentWinner.id === entry.id
                    ? "Active"
                    : "Overridden"
                : next === null
                  ? "Expired"
                  : "Scheduled",
            },
            {
              details: {
                cadence: entry.kind,
                timezone: entry.timezone,
                replicaRange: `${entry.min}–${entry.max}`,
                cpuTargetPercent: entry.cpu,
                memoryTargetPercent: entry.memory,
                ...(active ? { endsAt: utc(active.end) } : {}),
              },
              links: canWrite(ctx)
                ? [
                    launch("Remove schedule", "runtime-capacity-remove", {
                      override: entry.id,
                    }),
                  ]
                : [],
            },
          );
        }),
        {
          empty: "No temporary capacity schedules.",
          description:
            "One-time schedules take precedence over weekly schedules. Among schedules of the same cadence, the latest created takes precedence.",
        },
      ),
      section("Effective compute capacity", effective),
    ],
    actions,
  };
}
