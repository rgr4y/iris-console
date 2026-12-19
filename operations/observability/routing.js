import { nextCron } from "./cron.js";
import {
  action,
  admin,
  ensure,
  inspect,
  launch,
  readers,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
import { scopeFacts } from "./traffic.js";

const inspectOnly = { readOnly: true, roles: readers };
function drain(ctx) {
  const state = (ctx.state.observability.drain ??= {
    status: "Disabled",
    filter: "ERROR",
  });
  const destination =
    "storage.googleapis.com/projects/_/buckets/" +
    ctx.scope.project +
    "-fixture-archive";
  const writer =
    "serviceAccount:" + ctx.scope.project + "-fixture-writer@example.invalid";
  const facts = () => ({
    ...scopeFacts(ctx),
    Destination: destination,
    Writer: writer,
    Filter: state.filter,
    "Delivery state": state.status,
    "Cost estimate": "Unavailable in sandbox",
    "Archive permission": "Separate from source log access",
  });
  return {
    id: "log-drain",
    group: "Observability",
    title: "Log drain",
    description:
      "Model service-scoped log export and verify evidence independently of route configuration.",
    facts: facts(),
    sections: [],
    actions: [
      action(
        "configure-fixture-drain",
        "Configure log drain",
        "Set the fixture's source filter and wait for delivery verification.",
        [
          select(
            "filter",
            "Minimum severity",
            ["ERROR", "WARNING", "INFO"],
            state.filter,
          ),
        ],
        ({ filter }) => {
          state.filter = filter;
          state.status = "Configured, awaiting receipt";
          return result(
            "Log drain configured",
            "Review independent fixture delivery evidence before calling this verified.",
            { status: "pending", facts: facts() },
          );
        },
        {
          roles: admin,
          preview: ({ filter }) => ({
            target: ctx.scope.resource,
            summary: "Configure the fixture archive sink.",
            changes: {
              Destination: destination,
              Writer: writer,
              Filter: filter,
            },
          }),
        },
      ),
      action(
        "verify-fixture-drain",
        "Reconcile log delivery",
        "Check whether a synthetic match landed in the named fixture archive.",
        [
          select("delivery", "Fixture response", [
            "Received",
            "Delayed",
            "Writer permission denied",
            "Filter mismatch",
          ]),
        ],
        ({ delivery }) => {
          ensure(
            state.status !== "Disabled",
            "Configure the log drain before checking a receipt.",
            409,
          );
          if (delivery === "Received") {
            state.status = "Verified fixture receipt";
            return result(
              "Fixture receipt verified",
              "Read-back found the synthetic event in the selected archive.",
              { facts: facts() },
            );
          }
          state.status = delivery;
          return result(
            "Receipt unverified",
            "The destination has no verified matching receipt. Reconcile when the source is ready.",
            { status: "pending", facts: facts() },
          );
        },
        { roles: admin },
      ),
      action(
        "disable-fixture-drain",
        "Disable log drain",
        "Stop simulated routing to the fixture destination.",
        [],
        () => {
          state.status = "Disabled";
          return result(
            "Log drain disabled",
            "Read-back confirms routing stopped in this environment.",
            { facts: facts() },
          );
        },
        { roles: admin, destructive: true },
      ),
    ],
  };
}
function tracing(ctx) {
  const trace = (ctx.state.observability.tracing ??= { enabled: false });
  const target = "projects/" + ctx.scope.project + "/traces";
  return {
    id: "application-traces",
    group: "Observability",
    title: "Application traces",
    description:
      "Review and simulate the current environment's trace connection.",
    facts: {
      ...scopeFacts(ctx),
      Target: target,
      Connection: trace.enabled ? "Configured" : "Not configured",
      Ingest: "Unverified",
    },
    sections: [],
    actions: [
      action(
        "set-fixture-tracing",
        "Update trace connection",
        "Configure a simulated trace target for the currently selected project.",
        [
          select(
            "enabled",
            "Connection",
            ["Enabled", "Disabled"],
            trace.enabled ? "Enabled" : "Disabled",
          ),
        ],
        ({ enabled }) => {
          trace.enabled = enabled === "Enabled";
          return result(
            "Trace connection updated",
            "Read-back confirmed the local configuration. Telemetry ingest is unverified.",
            { facts: { Target: target, Connection: enabled } },
          );
        },
        { roles: admin },
      ),
      action(
        "inspect-fixture-tracing",
        "Inspect trace destination",
        "Resolve the selected environment to its projected trace destination.",
        [
          select("source", "Fixture source response", [
            "Trace available",
            "No trace",
            "Delayed",
            "Denied",
          ]),
        ],
        ({ source }) => {
          const available =
            trace.enabled && ctx.scope.deployed && source === "Trace available";
          return inspect(
            "Trace destination",
            !trace.enabled
              ? "Connect this environment before looking for traces."
              : "The trace destination resolves only to the active project and service.",
            {
              facts: {
                ...scopeFacts(ctx),
                Target: target,
                Ingest: available
                  ? "Fixture trace recorded"
                  : !trace.enabled
                    ? "Disconnected"
                    : !ctx.scope.deployed
                      ? "No deployment"
                      : source,
              },
              sections: [
                section(
                  "Scoped Trace results",
                  available
                    ? [
                        row(
                          "trace-invoice-184",
                          {
                            Trace: "trace-invoice-184",
                            Service: ctx.scope.resource,
                            Revision: ctx.scope.revision,
                            Latency: "840 ms",
                          },
                          {
                            links: [
                              {
                                ...launch(
                                  "Inspect correlated request logs",
                                  "query-logs",
                                  {
                                    source: "Request",
                                    route: "/invoices/{id}",
                                    status: "5XX",
                                  },
                                ),
                                view: "logs",
                              },
                            ],
                          },
                        ),
                      ]
                    : [],
                  { empty: "No matching fixture trace available." },
                ),
              ],
            },
          );
        },
        inspectOnly,
      ),
    ],
  };
}
function scheduledCommands(ctx) {
  const state = (ctx.state.observability.schedule ??= {
    hour: "2",
    minute: "15",
    last: "Failure",
    alerts: 1,
  });
  const cron = () =>
    state.expression ?? state.minute + " " + state.hour + " * * *";
  const eligibility =
    ctx.scope.status === "Running" && Boolean(ctx.scope.deployed);
  const facts = () => ({
    ...scopeFacts(ctx),
    Eligibility: eligibility ? "Running environment" : "No running deployment",
    UTC: cron(),
    "Next run": eligibility ? nextCron(cron()) : "Paused",
    "Last outcome": state.last,
    "Failure alert deliveries": String(state.alerts),
    Deduplication: "One alert per consecutive failure streak",
  });
  return {
    id: "command-alerts",
    group: "Observability",
    title: "Scheduled command alerts",
    description:
      "Inspect the daily reconciliation schedule and how successive command failures notify the on-call team.",
    facts: facts(),
    sections: [
      section(
        "Command history",
        ctx.scope.deployed
          ? [
              row(
                "reconciliation",
                {
                  Command: "Reconcile invoices",
                  "Exit code": state.last === "Failure" ? "1" : "0",
                  "Recorded time": new Date(
                    ctx.state.observability.capturedAt - 12 * 60_000,
                  ).toISOString(),
                },
                {
                  links: [
                    {
                      ...launch("Inspect scoped command logs", "query-logs", {
                        source: "Command",
                      }),
                      view: "logs",
                    },
                  ],
                },
              ),
            ]
          : [],
        { empty: "No deployment has run this schedule." },
      ),
    ],
    actions: [
      action(
        "change-fixture-command-time",
        "Change daily command schedule",
        "Validate and store a fixed daily UTC time or a numeric five-field cron expression.",
        [
          select("preset", "Schedule mode", [
            "Fixed 02:15 UTC",
            "Custom daily UTC",
            "Custom cron",
          ]),
          select(
            "hour",
            "UTC hour",
            Array.from({ length: 24 }, (_, hour) => String(hour)),
            state.hour,
            { when: { key: "preset", value: "Custom daily UTC" } },
          ),
          select(
            "minute",
            "UTC minute",
            Array.from({ length: 60 }, (_, minute) => String(minute)),
            state.minute,
            { when: { key: "preset", value: "Custom daily UTC" } },
          ),
          text("expression", "Custom cron in UTC", state.expression ?? cron(), {
            when: { key: "preset", value: "Custom cron" },
          }),
        ],
        ({ preset, hour, minute, expression }) => {
          if (preset === "Custom cron") {
            nextCron(expression);
            state.expression = expression.trim().split(/\s+/).join(" ");
          } else {
            delete state.expression;
            Object.assign(
              state,
              preset === "Fixed 02:15 UTC"
                ? { hour: "2", minute: "15" }
                : { hour, minute },
            );
          }
          return result(
            "Schedule updated",
            "Read-back confirms the validated UTC expression and its next run.",
            { facts: facts() },
          );
        },
      ),
      action(
        "simulate-fixture-command-alert",
        "Simulate command outcome",
        "Verify deduplication and reset after a successful run.",
        [select("outcome", "Command outcome", ["Failure", "Success"])],
        ({ outcome }) => {
          ensure(
            eligibility,
            "Start the environment before simulating a scheduled run.",
            409,
          );
          if (outcome === "Failure" && state.last !== "Failure") state.alerts++;
          state.last = outcome;
          return result(
            "Outcome recorded",
            "Read-back confirmed the current failure streak and alert count.",
            { facts: facts() },
          );
        },
      ),
    ],
  };
}
export function routingViews(ctx) {
  return [drain(ctx), tracing(ctx), scheduledCommands(ctx)];
}
