import { alertView } from "./alerts.js";
import {
  action,
  go,
  inspect,
  launch,
  readers,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { scopeFacts } from "./traffic.js";

const read = { readOnly: true, roles: readers };
const period = () =>
  select(
    "period",
    "Time window",
    ["15 minutes", "60 minutes", "24 hours"],
    "60 minutes",
  );
const scale = { "15 minutes": 0.25, "60 minutes": 1, "24 hours": 9.3 };
const source = () =>
  select(
    "sourceState",
    "Fixture response",
    ["Ready", "Zero requests", "No data", "Delayed", "Denied", "Failed"],
    "Ready",
  );
function health(ctx, values) {
  const ready =
    Boolean(ctx.scope.deployed) &&
    (values.sourceState === "Ready" || values.sourceState === "Zero requests");
  const count =
    values.sourceState === "Zero requests"
      ? 0
      : Math.round(
          ctx.scope.requests *
            scale[values.period] *
            (values.domain === "Preview" ? 0.08 : 1),
        );
  const traffic = section(
    "Serving traffic",
    Object.entries(ctx.state.traffic)
      .map(([revision, share]) =>
        row(
          revision,
          {
            Revision: revision,
            Share: share + "%",
          },
          {
            links: [
              {
                ...launch("Inspect revision logs", "query-logs", {
                  revision,
                  period:
                    values.period === "24 hours"
                      ? "1440"
                      : values.period.split(" ")[0],
                }),
                view: "logs",
              },
            ],
          },
        ),
      )
      .filter((entry) => entry.cells.Share !== "0%"),
  );
  const metrics = section(
    "Application telemetry",
    ready
      ? [
          row("requests", {
            Metric: "Requests",
            Value: String(count),
            Quality: "Exact fixture count",
          }),
          row("errors", {
            Metric: "Error rate",
            Value: count
              ? (
                  ctx.scope.errors * (values.period === "15 minutes" ? 1.2 : 1)
                ).toFixed(2) + "%"
              : "Unavailable",
            Quality: count ? "Exact fixture rate" : "Zero denominator",
          }),
          row("latency", {
            Metric: "P95 latency",
            Value: count
              ? values.period === "15 minutes"
                ? "390 ms"
                : "310 ms"
              : "Unavailable",
            Quality: count ? "Fixture percentile" : "No observations",
          }),
          row("visits", {
            Metric: "Visits",
            Value: String(Math.round(count * 0.32)),
            Quality: "Estimated",
          }),
          row("views", {
            Metric: "Page views",
            Value: String(Math.round(count * 0.56)),
            Quality: "Estimated",
          }),
        ]
      : [],
    { empty: "Monitoring source: " + values.sourceState.toLowerCase() + "." },
  );
  const audience = section(
    "Audience",
    ready && count
      ? [
          row("referrer", {
            Dimension: "Top referrer",
            Value: "direct",
            Quality: "Estimated",
          }),
          row("country", {
            Dimension: "Top country",
            Value: "US",
            Quality: "Estimated",
          }),
          row("page", {
            Dimension: "Top page",
            Value: "/invoices",
            Quality: "Estimated",
          }),
        ]
      : [],
    { empty: "No audience estimate for this window." },
  );
  return {
    facts: {
      ...scopeFacts(ctx),
      Domain: values.domain,
      Window: values.period,
      Monitoring: ctx.scope.deployed ? values.sourceState : "No deployment",
      "Telemetry timestamp": new Date(
        ctx.state.observability.capturedAt,
      ).toISOString(),
      "Latest deployment": ctx.scope.deployed || "Not deployed",
      "Latest built": ctx.state.latestBuilt,
      "Latest available": ctx.state.latestReady,
    },
    sections: [traffic, metrics, audience],
  };
}
const valuesForQueue = (period) => ({
  processed: Math.round(87 * scale[period]) + " tasks",
  duration: period === "15 minutes" ? "980 ms" : "740 ms",
  memory: period === "15 minutes" ? "232 MiB" : "199 MiB",
});
export function healthViews(ctx) {
  const defaults = {
    period: "60 minutes",
    domain: "App",
    sourceState: "Ready",
  };
  const healthView = {
    id: "health",
    group: "Observability",
    title: "Environment health",
    description:
      "Compare the serving revisions, request impact and source freshness.",
    ...health(ctx, defaults),
    links: [
      go("Regional incidents", "regional-incidents"),
      go("Recent releases", "deployments"),
      go("Traffic by path", "requests"),
    ],
    actions: [
      action(
        "inspect-health-window",
        "Filter health and audience",
        "Compare telemetry under the chosen domain and window.",
        [
          select("domain", "Domain", ["App", "Preview"], "App"),
          period(),
          source(),
        ],
        (values) =>
          inspect(
            "Environment telemetry",
            "Serving traffic remains available even when monitoring telemetry is missing.",
            health(ctx, values),
          ),
        read,
      ),
    ],
  };
  const workerResource =
    "projects/" +
    ctx.scope.project +
    "/locations/" +
    ctx.scope.region +
    "/workerPools/invoice-worker";
  const metrics = {
    id: "resource-metrics",
    group: "Observability",
    title: "Resource metrics",
    description:
      "Compare workload saturation using the resource and time selected in review.",
    facts: scopeFacts(ctx),
    sections: [
      section("Sources", [
        row("cpu", {
          Metric: "CPU utilization",
          Source: "Cloud Monitoring fixture",
        }),
        row("memory", {
          Metric: "Memory utilization",
          Source: "Cloud Monitoring fixture",
        }),
      ]),
    ],
    actions: [
      action(
        "inspect-resource-metrics",
        "Inspect resource metrics",
        "Read a detailed utilization series for this environment.",
        [
          select("resource", "Resource", [
            ctx.scope.resource,
            { value: workerResource, label: "Invoice queue worker" },
          ]),
          period(),
          source(),
        ],
        (values) => {
          const sourceState =
            !ctx.scope.deployed &&
            ["Ready", "Zero requests"].includes(values.sourceState)
              ? "Not deployed"
              : values.sourceState;
          return inspect(
            "Utilization series",
            "The resource and window shown here remain fixed for this investigation.",
            {
              facts: {
                ...scopeFacts(ctx),
                Workload: values.resource,
                "Metrics source": "Cloud Monitoring fixture",
                "Capturing project": ctx.scope.project,
                Window: values.period,
                Source: sourceState,
              },
              sections: [
                section(
                  "Samples",
                  sourceState === "Zero requests"
                    ? [
                        row("idle", {
                          Sample: "Window",
                          CPU: "0%",
                          Memory: "Fixture idle baseline",
                        }),
                      ]
                    : sourceState === "Ready"
                      ? [10, 20, 30].map((sample, i) =>
                          row(i, {
                            Sample: String(i + 1),
                            CPU:
                              Math.min(
                                95,
                                Math.round(
                                  sample * Math.sqrt(scale[values.period]),
                                ),
                              ) + "%",
                            Memory:
                              sample +
                              (values.resource === workerResource ? 41 : 23) +
                              "%",
                          }),
                        )
                      : [],
                  {
                    empty:
                      sourceState === "Not deployed"
                        ? "This workload is not deployed. No utilization samples are available."
                        : "The telemetry source reported " +
                          sourceState.toLowerCase() +
                          ".",
                  },
                ),
              ],
            },
          );
        },
        read,
      ),
    ],
  };
  const queues = {
    id: "queue-health",
    group: "Observability",
    title: "Queue health",
    description:
      "Separate queue backlog from worker availability and historical failed jobs.",
    facts: { ...scopeFacts(ctx), "Current workload": ctx.scope.status },
    sections: [
      section("Queue sources", [
        row("default", { Queue: "default", Mapping: "Cloud Tasks" }),
        row("unknown", {
          Queue: "imports",
          Mapping: "Worker mapping unavailable",
        }),
      ]),
    ],
    actions: [
      action(
        "inspect-queue-performance",
        "Inspect queue performance",
        "Read backlog, worker and failed-job evidence separately.",
        [select("queue", "Queue", ["default", "imports"]), period()],
        ({ queue, period }) =>
          inspect(
            "Queue evidence",
            "Historical failures are independent of the current worker state.",
            {
              facts: {
                ...scopeFacts(ctx),
                Queue: queue,
                Window: period,
                Backlog:
                  queue === "default" ? "4 fixture tasks" : "Unknown mapping",
                "Current workload": ctx.scope.status,
              },
              sections: [
                section(
                  "Queue measurements",
                  queue === "default" && ctx.scope.deployed
                    ? [
                        row("rate", {
                          Signal: "Throughput",
                          Value: valuesForQueue(period).processed,
                          Source: "Cloud Tasks fixture",
                        }),
                        row("latency", {
                          Signal: "Duration P95",
                          Value: valuesForQueue(period).duration,
                          Source: "Worker process fixture",
                        }),
                        row("memory", {
                          Signal: "Memory P95",
                          Value: valuesForQueue(period).memory,
                          Source: "Worker process fixture",
                        }),
                        row("workers", {
                          Signal: "Active workers",
                          Value: ctx.scope.status === "Running" ? "2" : "0",
                          Source: "Worker process fixture",
                        }),
                      ]
                    : [],
                  { empty: "No mapped worker or deployment." },
                ),

                section(
                  "Historical failed jobs",
                  ctx.scope.deployed &&
                    queue === "default" &&
                    period !== "15 minutes"
                    ? [
                        row(
                          "job-1",
                          {
                            Job: "Invoice reconciliation",
                            Result: "Timed out",
                            Age: "22 min",
                          },
                          {
                            links: [
                              {
                                ...launch("Inspect worker logs", "query-logs", {
                                  source: "Queue",
                                  period: period === "24 hours" ? "1440" : "60",
                                }),
                                view: "logs",
                              },
                            ],
                          },
                        ),
                      ]
                    : [],
                  {
                    empty:
                      queue === "default"
                        ? "No historical failed jobs in this window."
                        : "This queue is not mapped to a job source.",
                  },
                ),
              ],
            },
          ),
        read,
      ),
    ],
  };
  const incidents = {
    id: "regional-incidents",
    group: "Observability",
    title: "Regional incidents",
    description:
      "Check platform incident relevance separately from application telemetry.",
    facts: scopeFacts(ctx),
    sections: [],
    actions: [
      action(
        "match-regional-incidents",
        "Check regional incidents",
        "Compare fixture provider events with the current region and service.",
        [
          select("providerState", "Fixture source", [
            "Regional incident",
            "Unrelated incident",
            "Unavailable",
          ]),
        ],
        ({ providerState }) =>
          inspect(
            "Regional event check",
            providerState === "Unavailable"
              ? "Provider status is unknown."
              : "A public event does not establish application impact.",
            {
              facts: {
                ...scopeFacts(ctx),
                Source: "Simulated provider bulletin",
                Checked: new Date().toISOString(),
              },
              sections: [
                section(
                  "Provider bulletin",
                  providerState === "Unavailable"
                    ? []
                    : [
                        row("provider-1", {
                          Component: "Cloud Run",
                          Region:
                            providerState === "Regional incident"
                              ? ctx.scope.region
                              : "europe-west1",
                          Relevance:
                            providerState === "Regional incident"
                              ? "Region and service match"
                              : "Different region",
                        }),
                      ],
                  { empty: "Provider source unavailable." },
                ),
              ],
            },
          ),
        read,
      ),
    ],
  };
  return [healthView, metrics, queues, alertView(ctx), incidents];
}
