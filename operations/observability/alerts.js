import {
  action,
  ensure,
  go,
  inspect,
  launch,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { scopeFacts } from "./traffic.js";

const active = [
  {
    id: "request-errors",
    label: "Invoice error spike",
    severity: "High",
    owner: "Platform on-call",
    age: 9,
    link: {
      ...launch("Investigate errors", "query-logs", {
        source: "Request",
        status: "5XX",
        route: "/invoices/{id}",
      }),
      view: "logs",
    },
  },
  {
    id: "command-exits",
    label: "Reconciliation failures",
    severity: "Warning",
    owner: "Data on-call",
    age: 12,
    link: go("Inspect schedule", "command-alerts"),
  },
];
export function alertView(ctx) {
  const state = (ctx.state.observability.alerts ??= { records: [] });
  const available =
    ctx.scope.project === "notarydash" && ctx.scope.deployed ? active : [];
  const selection = () =>
    select(
      "alert",
      "Alert",
      available.map(({ id, label }) => ({ value: id, label })),
    );
  const lastEvent = (id) =>
    state.records.findLast((record) => record.alert === id);
  const status = (id) => lastEvent(id)?.change ?? "Open";
  const history = (id) =>
    section(
      "Acknowledgment history",
      state.records
        .filter((record) => !id || record.alert === id)
        .map((record, index) =>
          row(index, {
            Alert: record.alert,
            Time: record.at,
            Role: record.role,
            Change: record.change,
          }),
        ),
      { empty: "No acknowledgments recorded." },
    );
  return {
    id: "alerts",
    group: "Observability",
    title: "Alerts",
    description:
      "Find the owner, acknowledge the alert and follow the evidence for the active environment.",
    facts: scopeFacts(ctx),
    sections: [
      section(
        "Environment alerts",
        available.map((alert) =>
          row(
            alert.id,
            {
              Alert: alert.label,
              Severity: alert.severity,
              Owner: alert.owner,
              Age:
                Math.max(
                  alert.age,
                  Math.round(
                    (Date.now() - ctx.state.observability.capturedAt) / 60_000,
                  ) + alert.age,
                ) + " min",
            },
            {
              status: status(alert.id),
              links: [
                alert.link,
                launch("Read alert activity", "inspect-alert-history", {
                  alert: alert.id,
                }),
                launch(
                  status(alert.id) === "Open"
                    ? "Acknowledge alert"
                    : "Reopen alert",
                  "update-alert-status",
                  {
                    alert: alert.id,
                    status:
                      status(alert.id) === "Open" ? "Acknowledged" : "Open",
                  },
                ),
              ],
            },
          ),
        ),
        { empty: "No fixture alerts for this environment." },
      ),
    ],
    actions: available.length
      ? [
          action(
            "inspect-alert-history",
            "Inspect alert history",
            "Read recorded status transitions for a scoped alert.",
            [selection()],
            ({ alert }) =>
              inspect(
                "Alert history",
                "This records fixture acknowledgments separately from the source signal.",
                {
                  facts: { ...scopeFacts(ctx), State: status(alert) },
                  sections: [history(alert)],
                },
              ),
            { readOnly: true, roles: readers },
          ),
          action(
            "update-alert-status",
            "Update alert status",
            "Record acknowledgment or reopen the scoped alert.",
            [selection(), select("status", "Status", ["Open", "Acknowledged"])],
            ({ alert, status: change }) => {
              ensure(
                available.some(({ id }) => id === alert),
                "Alert is outside the current environment.",
                403,
              );
              if (status(alert) !== change)
                state.records.push({
                  alert,
                  at: new Date().toISOString(),
                  role: ctx.role,
                  change,
                });
              return result(
                "Alert state confirmed",
                "Read-back confirmed the alert state and the recorded change history.",
                {
                  facts: { ...scopeFacts(ctx), State: status(alert) },
                  sections: [history(alert)],
                },
              );
            },
          ),
        ]
      : [],
  };
}
