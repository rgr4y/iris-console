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
  readers,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
import {
  canWrite,
  checkedOutcome,
  executionDisabled,
  find,
  integer,
  read,
  requireDeployment,
  scopeFacts,
  target,
  variants,
  choices,
} from "./common.js";

const filters = [
  option("all", "All commands"),
  option("Console", "Console sessions"),
  option("API", "API"),
  option("CLI", "CLI"),
];
export const maintenanceJobs = [
  option("queue-depth", "Inspect queue depth"),
  option("index-rebuild", "Rebuild sandbox signing index"),
];
const filterLabel = (value) => filters.find((f) => f.value === value).label;

export function commandView(ctx, state) {
  const { scope, role } = ctx;
  const { commands } = state;
  const sources = state.commandFilters ?? {};
  const filter = sources[role] ?? "all";
  const consoleVisible = (item) =>
    item.source !== "Console" || role === "admin" || item.owner === role;
  const authorized = commands.filter(consoleVisible);
  const visible = authorized.filter(
    (item) => filter === "all" || item.source === filter,
  );
  const workers = state.workers.filter(
    (worker) => worker.status !== "Submitted",
  );
  const computeChoices = [option("web", "Web service"), ...choices(workers)];
  const resource = (id) =>
    id === "web" ? scope.resource : target(ctx, "workerPools", id);
  const choose = (items) =>
    select(
      "execution",
      "Execution",
      items.map((item) => option(item.id, `${item.task} · ${item.id}`)),
    );
  const deadline = 30 * 60_000;
  const idle = 15 * 60_000;
  const off = executionDisabled(ctx);
  const stale = (item) => Date.now() >= item.expiresAt;
  const pending = (item) => ["Running", "Open"].includes(item.status);
  const display = (item) =>
    pending(item) && stale(item)
      ? "Expired · awaiting reconciliation"
      : item.status;
  const nextId = (kind) => `${scope.id}-${kind}-${++state.serial}`;
  const create = (source, input, original) => {
    requireDeployment(ctx);
    ensure(
      commands.length < 120,
      "Clear completed history before creating another execution.",
      409,
    );
    if (input.target !== "web")
      find(workers, input.target, "ready compute target");
    const { workload, limit } = input;
    if (workload === "index-rebuild") {
      ensure(
        scope.environment !== "Production" && role === "admin",
        "Index rebuilds require an administrator in Development.",
        403,
      );
      ensure(
        input.target !== "web",
        "Use a worker pool for the sandbox index rebuild.",
      );
    }
    integer(limit, 1, 100, "Sample limit");
    ensure(
      !commands.some(
        (item) =>
          item.status === "Running" &&
          item.workload === workload &&
          item.target === input.target,
      ),
      "An execution for this job and target is already running. Reconcile it before starting another.",
      409,
    );
    const record = {
      id: nextId("command"),
      source,
      workload,
      task: maintenanceJobs.find((job) => job.value === workload).label,
      limit,
      target: input.target,
      startedAt: now(),
      owner: role,
      status: "Running",
      expiresAt: Date.now() + deadline,
      output: "The sandbox job was accepted. Awaiting execution read-back.",
      ...(original ? { original } : {}),
    };
    commands.unshift(record);
    return result(
      "Maintenance job submitted",
      "The sandbox will report its exit state when the execution is reconciled.",
      {
        status: "pending",
        facts: {
          Execution: record.id,
          Target: resource(record.target),
          "Time limit": "30 minutes",
        },
        links: [
          launch("Reconcile execution", "runtime-command-reconcile", {
            execution: record.id,
          }),
        ],
      },
    );
  };
  const retryable = visible.filter(
    (item) =>
      item.workload &&
      !pending(item) &&
      (item.owner === role || role === "admin"),
  );
  const actions = [
    action(
      "runtime-command-filter",
      "Filter command source",
      "Save your command history source for this environment.",
      [select("source", "Command source", filters, filter)],
      (v) => {
        (state.commandFilters ??= {})[role] = v.source;
        return result(
          "Command source selected",
          `Showing ${filterLabel(v.source)} for ${scope.environment}.`,
        );
      },
      { roles: readers },
    ),
    action(
      "runtime-command-eligibility",
      "Review console eligibility",
      "Review diagnostic access, the selected target and the session boundary.",
      [select("target", "Compute target", computeChoices)],
      (v) => {
        if (v.target !== "web") find(workers, v.target, "ready compute target");
        const allowed = canWrite(ctx) && !off;
        return inspect(
          "Console eligibility reviewed",
          allowed
            ? "The active role can open a read-only diagnostic session in the fixture."
            : canWrite(ctx)
              ? off
              : "Diagnostic sessions require an Administrator or Operator.",
          {
            facts: {
              Eligibility: allowed ? "Eligible" : "Denied",
              Role: role,
              Target: resource(v.target),
              "Idle timeout": "15 minutes",
              "Session access": "Read-only diagnostic snapshot",
            },
          },
        );
      },
      read,
    ),
    action(
      "runtime-console-open",
      "Open diagnostic session",
      "Create a read-only console record for the selected compute target.",
      [select("target", "Compute target", computeChoices), variants()],
      (v) => {
        requireDeployment(ctx);
        if (v.target !== "web") find(workers, v.target, "ready compute target");
        ensure(
          commands.length < 120,
          "Clear completed history before opening another session.",
          409,
        );
        ensure(
          !commands.some(
            (item) =>
              item.source === "Console" &&
              item.status === "Open" &&
              item.owner === role,
          ),
          "Terminate the existing diagnostic session before opening another.",
          409,
        );
        const failure = checkedOutcome(v.outcome, resource(v.target));
        if (failure) return failure;
        const session = {
          id: nextId("session"),
          source: "Console",
          task: "Read-only diagnostics",
          target: v.target,
          startedAt: now(),
          expiresAt: Date.now() + idle,
          owner: role,
          status: "Open",
          output: `Diagnostics opened for ${v.target}. Environment ${scope.environment} is ${scope.status.toLowerCase()}.`,
        };
        commands.unshift(session);
        return result(
          "Diagnostic session open",
          "The read-only session records its owner and closes after 15 minutes without activity.",
          {
            status: "pending",
            facts: {
              Session: session.id,
              Owner: role,
              Target: resource(v.target),
            },
            links: [
              launch("Inspect session", "runtime-command-inspect", {
                execution: session.id,
              }),
              launch("Terminate session", "runtime-console-terminate", {
                execution: session.id,
              }),
            ],
          },
        );
      },
      {
        disabled: off,
        preview: (v) => ({
          target: resource(v.target),
          changes: { Owner: role, "Idle timeout": "15 minutes" },
        }),
      },
    ),
    action(
      "runtime-console-terminate",
      "Terminate diagnostic session",
      "Close a session you own or close it as an administrator.",
      [
        choose(
          authorized.filter(
            (item) => item.source === "Console" && item.status === "Open",
          ),
        ),
      ],
      (v) => {
        const session = find(authorized, v.execution, "diagnostic session");
        ensure(
          session.source === "Console" && session.status === "Open",
          "This diagnostic session is closed.",
          409,
        );
        ensure(
          session.owner === role || role === "admin",
          "Only the owner or an administrator can close this session.",
          403,
        );
        session.status = stale(session) ? "Expired" : "Terminated";
        session.finishedAt = now();
        return result(
          "Diagnostic session closed",
          `${session.id} is ${session.status.toLowerCase()}. Its output remains in command history.`,
          {
            facts: {
              Owner: session.owner,
              Session: session.id,
              Status: session.status,
            },
          },
        );
      },
      { rowOnly: true },
    ),
    action(
      "runtime-command-run",
      "Run approved maintenance job",
      "Run an allowlisted non-interactive job with bounded input on selected compute.",
      [
        select(
          "workload",
          "Approved job",
          role === "admin" && scope.environment !== "Production"
            ? maintenanceJobs
            : maintenanceJobs.slice(0, 1),
        ),
        select("target", "Compute target", computeChoices),
        number("limit", "Maximum records to sample", 20, 1, 100),
        variants(),
      ],
      (v) => {
        requireDeployment(ctx);
        return (
          checkedOutcome(v.outcome, resource(v.target)) ?? create("API", v)
        );
      },
      {
        disabled: off,
        preview: (v) => ({
          target: resource(v.target),
          changes: { "Time limit": "30 minutes", "Invocation source": "API" },
        }),
      },
    ),
    action(
      "runtime-command-reconcile",
      "Reconcile command result",
      "Record the observed exit state or keep execution unresolved.",
      [
        choose(
          authorized.filter(
            (item) =>
              item.status === "Running" &&
              (role === "admin" || item.owner === role),
          ),
        ),
        select("outcome", "Sandbox observation", [
          option("ok", "Succeeded"),
          option("failed", "Exited with code 1"),
          option("timeout", "Time limit reached"),
          option("unknown", "Read-back unavailable"),
        ]),
      ],
      (v) => {
        requireDeployment(ctx);
        const item = find(authorized, v.execution, "command execution");
        ensure(
          item.status === "Running",
          "The execution already has a final result.",
          409,
        );
        ensure(
          role === "admin" || item.owner === role,
          "Only the owner or an administrator can reconcile this command.",
          403,
        );
        if (v.outcome === "unknown" && !stale(item))
          return checkedOutcome("unknown", item.id);
        const status =
          stale(item) || v.outcome === "timeout"
            ? "Timed out"
            : v.outcome === "failed"
              ? "Failed"
              : "Succeeded";
        const outcomes = {
          "Timed out": ["124", "Execution reached the sandbox time limit."],
          Failed: [
            "1",
            "The fixture job did not complete because its sandbox dependency was busy.",
          ],
          Succeeded: [
            "0",
            `Completed ${item.task.toLowerCase()} with a limit of ${item.limit} records.`,
          ],
        };
        const [exit, output] = outcomes[status];
        Object.assign(item, {
          status,
          exit,
          output,
          finishedAt: now(),
          elapsed: Math.min(
            1800,
            Math.max(
              0,
              Math.floor((Date.now() - Date.parse(item.startedAt)) / 1000),
            ),
          ),
        });
        return result("Command exit recorded", output, {
          facts: { Execution: item.id, Status: status, "Exit code": exit },
          links: [
            launch("Inspect result", "runtime-command-inspect", {
              execution: item.id,
            }),
          ],
        });
      },
      { rowOnly: true, disabled: off },
    ),
    action(
      "runtime-command-inspect",
      "Inspect command result",
      "View safe command or session output without executing anything.",
      [choose(authorized)],
      (v) => {
        const item = find(authorized, v.execution, "command execution");
        return inspect("Execution details", item.output, {
          facts: {
            Execution: item.id,
            Source: item.source,
            Invoked: item.task,
            Target: resource(item.target),
            Started: item.startedAt,
            Status: display(item),
            "Exit code": item.exit ?? "—",
            "Elapsed time":
              item.elapsed === undefined ? "—" : `${item.elapsed}s`,
            ...(item.original ? { "Original execution": item.original } : {}),
            ...(item.owner ? { Owner: item.owner } : {}),
          },
        });
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-command-invocation",
      "View approved invocation",
      "Open the approved job name and bounded inputs separately from its output.",
      [choose(authorized.filter((item) => item.workload))],
      (v) => {
        const item = find(
          authorized.filter((entry) => entry.workload),
          v.execution,
          "approved job execution",
        );
        return inspect("Approved job invocation", item.task, {
          facts: {
            Execution: item.id,
            Source: item.source,
            Target: resource(item.target),
            "Record limit": String(item.limit),
          },
        });
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-command-output",
      "View copyable output",
      "Open recorded output in a separate result for copying.",
      [choose(authorized)],
      (v) => {
        const item = find(authorized, v.execution, "command execution");
        return inspect("Recorded output", item.output, {
          facts: { Execution: item.id },
        });
      },
      { ...read, rowOnly: true },
    ),
    action(
      "runtime-command-run-again",
      "Run maintenance job again",
      "Start a separate execution with the original approved job inputs.",
      [choose(retryable)],
      (v) => {
        const item = find(
          retryable,
          v.execution,
          "completed maintenance execution you own",
        );
        return create("API", item, item.id);
      },
      {
        rowOnly: true,
        disabled: off,
        preview: (v) => {
          const item = find(
            retryable,
            v.execution,
            "completed maintenance execution you own",
          );
          return {
            target: resource(item.target),
            changes: {
              "Original execution": item.id,
              "Approved job": item.task,
              "Maximum records": String(item.limit),
            },
          };
        },
      },
    ),
    action(
      "runtime-command-delete",
      "Delete command history entry",
      "Remove a completed execution record, including its recorded output.",
      [
        choose(visible.filter((item) => !pending(item))),
        text("confirm", "Type the execution ID"),
      ],
      (v) => {
        const item = find(authorized, v.execution, "command execution");
        ensure(
          !pending(item),
          "Reconcile or close the execution before removing its record.",
          409,
        );
        ensure(v.confirm === item.id, "Type the exact execution ID.");
        commands.splice(commands.indexOf(item), 1);
        return result(
          "Command history entry deleted",
          "The selected record was removed from this environment's command history.",
          { facts: { Execution: item.id } },
        );
      },
      { roles: admin, rowOnly: true, destructive: true },
    ),
  ];

  return {
    id: "runtime-commands",
    group: "Runtime",
    title: "Commands",
    description:
      "Review bounded maintenance jobs, source-specific history and diagnostic access.",
    facts: { ...scopeFacts(ctx), "Command source": filterLabel(filter) },
    links: [go("Workloads", "workloads"), go("View logs", "logs")],
    sections: [
      section(
        "Command history",
        visible.map((item) =>
          row(
            item.id,
            {
              Execution: item.id,
              Source: item.source,
              Activity: item.task,
              Status: display(item),
            },
            {
              links: [
                launch("View result", "runtime-command-inspect", {
                  execution: item.id,
                }),
                launch("View copyable output", "runtime-command-output", {
                  execution: item.id,
                }),
                ...(item.workload
                  ? [
                      launch("View invocation", "runtime-command-invocation", {
                        execution: item.id,
                      }),
                    ]
                  : []),
                ...(canWrite(ctx) &&
                item.status === "Running" &&
                (role === "admin" || item.owner === role)
                  ? [
                      launch("Reconcile result", "runtime-command-reconcile", {
                        execution: item.id,
                      }),
                    ]
                  : []),
                ...(canWrite(ctx) && item.status === "Open"
                  ? [
                      launch("Terminate session", "runtime-console-terminate", {
                        execution: item.id,
                      }),
                    ]
                  : []),
                ...(canWrite(ctx) && retryable.includes(item)
                  ? [
                      launch("Run again", "runtime-command-run-again", {
                        execution: item.id,
                      }),
                    ]
                  : []),
                ...(role === "admin" && !pending(item)
                  ? [
                      launch("Delete record", "runtime-command-delete", {
                        execution: item.id,
                      }),
                    ]
                  : []),
              ],
            },
          ),
        ),
        {
          empty:
            filter === "all"
              ? "No activity in this environment."
              : `No ${filterLabel(filter)} entries in this environment.`,
        },
      ),
    ],
    actions,
  };
}
