import {
  action,
  admin,
  ensure,
  go,
  now,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import {
  checkedOutcome,
  hasDeployment,
  isRunning,
  notDeployed,
  scopeFacts,
  target,
  variants,
} from "./common.js";
import { computeView } from "./compute.js";
import { computeSettingsView } from "./compute-settings.js";
import { webView } from "./web.js";
import { workerView } from "./workers.js";
import { queueView, suspendQueues } from "./queues.js";
import { jobsView } from "./jobs.js";
import { commandView } from "./commands.js";
import { scheduleView } from "./schedules.js";

function fixture(ctx) {
  const { scope } = ctx;
  const deployed = hasDeployment(ctx);
  return {
    serial: 0,
    clock: Math.floor(Date.now() / 60000) * 60000,
    startedAt: scope.deployed || null,
    web: {
      revisions: [],
      capacity: {
        cpu: 4,
        memory: 8192,
        min: 2,
        max: 4,
        concurrency: 40,
        timeout: 60,
      },
      runtime: {
        php: "8.4",
        build: "Production assets",
        secret: "Application key",
      },
      probe: {
        startup: { type: "tcp", port: 8080, deadline: 2, interval: 5 },
        readiness: { type: "http", path: "/up", deadline: 2, interval: 5 },
        liveness: { type: "http", path: "/up", deadline: 2, interval: 10 },
      },
      cache: { strategy: "dynamic" },
    },
    workers: [
      {
        id: "background",
        status: "Ready",
        cpu: 2,
        memory: 4096,
        min: 1,
        max: 2,
        sleep: false,
        processes: [
          {
            id: "horizon",
            kind: "horizon",
            status: "Ready",
            count: 1,
            concurrency: 4,
            drain: 60,
            restarts: 0,
          },
        ],
      },
    ],
    queues: [
      {
        id: "default",
        type: "Standard",
        target: "background",
        memory: 4096,
        attempts: 3,
        timeout: 90,
        backoff: 30,
        min: 1,
        max: 2,
        waiting: deployed ? (scope.environment === "Production" ? 120 : 12) : 0,
        active: deployed ? 2 : 0,
        paused: false,
        completed: deployed ? 42 : 0,
        failures: deployed
          ? [
              {
                id: `${scope.id}-job-001`,
                task: "Rebuild signing index",
                error: "The fixture index was temporarily busy.",
                attempts: 3,
                startedAt: scope.deployed,
                failedAt: new Date(
                  Date.parse(scope.deployed) + 2000,
                ).toISOString(),
                elapsed: 2,
                status: "Failed",
                history: [],
              },
            ]
          : [],
      },
    ],
    commands: deployed
      ? [
          {
            id: `${scope.id}-command-000`,
            source: "CLI",
            owner: "operator",
            workload: "queue-depth",
            limit: 20,
            task: "Inspect queue depth",
            target: "background",
            startedAt: scope.deployed,
            elapsed: 2,
            status: "Succeeded",
            exit: "0",
            output: "Queue sample read successfully.",
          },
        ]
      : [],
    schedules: [
      {
        id: "nightly-index",
        task: "Rebuild signing index",
        timezone: "America/Los_Angeles",
        time: "02:00",
        enabled: true,
        runs: [],
      },
    ],
    scheduler: { active: "web", wake: true },
    overrides: [],
  };
}

function overview(ctx, state) {
  const { scope } = ctx;
  const running = isRunning(ctx);
  const deployed = hasDeployment(ctx);
  const actionLabel = running ? "Stop environment" : "Resume environment";
  const db = row(
    "database",
    {
      Resource: "Application database",
      Region: scope.region,
      State: "Retained",
    },
    { links: [go("View data services", "databases")] },
  );
  const rows = [
    row(
      "web",
      {
        Resource: "Web service",
        Region: scope.region,
        State: !deployed
          ? "Awaiting deployment"
          : running
            ? "Serving"
            : "Suspended",
      },
      {
        links: [go("Web settings", "runtime-web"), go("View logs", "logs")],
        details: {
          resource: scope.resource,
          revision: scope.revision,
          effectiveTraffic: running ? ctx.state.traffic : {},
        },
      },
    ),
    ...state.workers.map((worker) =>
      row(
        worker.id,
        {
          Resource: worker.id,
          Region: scope.region,
          State: running ? "Available" : "Suspended",
        },
        {
          links: [
            go("Worker settings", "runtime-workers"),
            go("View logs", "logs"),
          ],
          details: {
            resource: target(ctx, "workerPools", worker.id),
            processes: worker.processes.length,
          },
        },
      ),
    ),
    db,
    row(
      "queue-dependency",
      {
        Resource: "Managed queues",
        Region: scope.region,
        State: running ? "Available" : "Retained",
      },
      {
        links: [go("Queue depth", "runtime-queues")],
      },
    ),
  ];
  const lifecycle = action(
    "runtime-environment-lifecycle",
    actionLabel,
    running
      ? "Suspend service traffic, queue processing and schedules while retaining attached data."
      : "Restore service traffic and eligible worker and scheduler activity.",
    [
      select("scope", "Confirm environment", [
        {
          value: scope.id,
          label: `${scope.app} · ${scope.environment} · ${scope.project}`,
        },
      ]),
      variants(),
    ],
    (v) => {
      ensure(deployed, notDeployed, 409);
      ensure(v.scope === scope.id, "Confirm the exact environment.");
      const failure = checkedOutcome(v.outcome, scope.resource);
      if (failure) return failure;
      if (running) {
        scope.status = "Stopped";
        state.stoppedAt = now();
        suspendQueues(state.queues, state.stoppedAt);
        for (const run of [
          ...state.schedules.flatMap((entry) => entry.runs),
          ...(state.scheduler.history ?? []),
        ]) {
          if (run.status === "Running") {
            run.status = "Interrupted";
            run.reason = "Environment suspended while execution was active.";
          }
        }
        for (const command of state.commands) {
          if (!["Running", "Open"].includes(command.status)) continue;
          command.status =
            command.source === "Console" ? "Terminated" : "Interrupted";
          command.output = "Environment suspended during the sandbox session.";
          command.finishedAt = state.stoppedAt;
        }
      } else {
        scope.status = "Running";
        state.startedAt = now();
      }
      return result(
        running ? "Environment suspended" : "Environment serving",
        running
          ? "Effective traffic and active jobs are zero. Interrupted retries can be started again after resume."
          : `The configured traffic split is active again. Workers with a manual pause remain paused.`,
        {
          facts: {
            Environment: scope.status,
            Revision: scope.revision,
            "Effective traffic": running ? "0%" : "100%",
            Workers: String(state.workers.length),
          },
        },
      );
    },
    {
      roles: admin,
      disabled: deployed ? undefined : notDeployed,
      destructive: running,
      preview: () => ({
        target: scope.resource,
        changes: {
          "Effective traffic": running
            ? "100% → 0%"
            : "0% → configured revision split",
          "Worker pools": String(state.workers.length),
          "Attached data": "Retained",
        },
        warnings: running
          ? [
              "Active sessions and queue retries are interrupted. Other in-flight jobs return to the backlog. Attached resources retain their own costs.",
            ]
          : [],
      }),
    },
  );
  return {
    id: "workloads",
    group: "Runtime",
    title: "Workloads",
    description:
      "Inspect web capacity, workers and dependencies in this environment.",
    status: !deployed ? "Awaiting deployment" : running ? "Running" : "Stopped",
    tone: running && deployed ? "success" : "warning",
    facts: {
      ...scopeFacts(ctx),
      "Last deployment": scope.deployed || "Not deployed",
      "Last deployed revision": scope.revision,
      [running ? "Resumed at" : "Stopped at"]:
        (running ? (state.startedAt ?? scope.deployed) : state.stoppedAt) ||
        "Unavailable",
    },
    sections: [section("Environment architecture", rows)],
    links: [
      go("Deployments", "deployments"),
      go("Commands", "runtime-commands"),
      go("Schedules", "runtime-schedules"),
      go("Network", "domains"),
    ],
    notice: !running
      ? "Historical logs and failed jobs are available. Resume the environment to restore execution."
      : undefined,
    actions: [lifecycle],
  };
}

export function runtimeState(ctx) {
  return (ctx.state.runtime ??= fixture(ctx));
}

export function views(ctx) {
  const state = runtimeState(ctx);
  return [
    computeView(ctx, state),
    computeSettingsView(ctx, state),
    overview(ctx, state),
    webView(ctx, state),
    workerView(ctx, state),
    queueView(ctx, state),
    jobsView(ctx, state),
    commandView(ctx, state),
    scheduleView(ctx, state),
  ];
}
