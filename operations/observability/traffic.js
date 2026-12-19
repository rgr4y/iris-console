import {
  action,
  number,
  go,
  inspect,
  launch,
  option,
  readers,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";

const periods = [
  option("15", "Last 15 minutes"),
  option("60", "Last hour"),
  option("1440", "Last 24 hours"),
];
const statuses = ["Any", "2XX", "3XX", "4XX", "5XX"];
const sources = ["Any", "Request", "Application", "Queue", "Command"];
const severities = ["Any", "INFO", "WARNING", "ERROR"];
const requests = [
  {
    id: "r1",
    age: 2,
    path: "/invoices/184",
    route: "/invoices/{id}",
    status: 504,
    latency: 840,
    domain: "App",
    source: "Request",
    message: "Invoice upstream timeout",
    providerId: "req-1",
  },
  {
    id: "r2",
    age: 9,
    path: "/invoices/206",
    route: "/invoices/{id}",
    status: 502,
    latency: 610,
    domain: "App",
    source: "Request",
    message: "Invoice upstream retry",
    providerId: "req-2",
    missingRevision: true,
  },
  {
    id: "r3",
    age: 18,
    path: "/invoices/184",
    route: "/invoices/{id}",
    status: 200,
    latency: 210,
    domain: "App",
    source: "Request",
    message: "Invoice available",
    providerId: "req-3",
  },
  {
    id: "r4",
    age: 4,
    path: "/healthz",
    status: 200,
    latency: 23,
    domain: "App",
    source: "Request",
    message: "Health check passed",
    providerId: "req-4",
  },
  {
    id: "r5",
    age: 7,
    path: "/healthz",
    status: 403,
    latency: 12,
    domain: "Preview",
    source: "Request",
    message: "Edge blocked request",
    providerId: "req-5",
    blocked: true,
  },
  {
    id: "r6",
    age: 180,
    path: "/invoices/410",
    status: 404,
    latency: 51,
    domain: "App",
    source: "Request",
    message: "Invoice route label unavailable",
    providerId: "req-6",
  },
];
const records = [
  ...requests,
  {
    id: "a1",
    age: 3,
    source: "Application",
    message: "Invoice processing timed out",
    correlation: "invoice-test-184",
    providerId: "app-1",
  },
  {
    id: "q1",
    age: 5,
    source: "Queue",
    severity: "ERROR",
    message: "Invoice processing timed out",
    correlation: "invoice-test-184",
    missingRevision: true,
  },
  {
    id: "q2",
    age: 6,
    source: "Queue",
    severity: "ERROR",
    message: "Invoice processing timed out",
    correlation: "invoice-test-184",
    missingRevision: true,
  },
  {
    id: "c1",
    age: 12,
    source: "Command",
    severity: "ERROR",
    message: "Scheduled reconciliation exited 1",
    providerId: "cmd-1",
  },
];
const statusClass = (status) =>
  status ? Math.floor(status / 100) + "XX" : null;
const severityOf = (entry) =>
  entry.severity ??
  (entry.status >= 500 ? "ERROR" : entry.status >= 400 ? "WARNING" : "INFO");
const scopeFacts = (ctx) => ({
  Project: ctx.scope.project,
  Region: ctx.scope.region,
  Environment: ctx.scope.environment,
  Resource: ctx.scope.resource,
});
export { scopeFacts };

function telemetry(ctx) {
  return (ctx.state.observability ??= {
    capturedAt: Date.now(),
    revision: ctx.scope.revision,
  });
}
function logFields(ctx) {
  return [
    select("period", "Time window", periods, "60"),
    number("page", "Historical page", 1, 1, 3),
    select("domain", "Domain", ["Any", "App", "Preview"], "Any"),
    select("access", "Request access", ["Any", "Allowed", "Blocked"], "Any"),
    select("source", "Source", sources, "Any"),
    select("severity", "Severity", severities, "Any"),
    select("status", "Response class", statuses, "Any"),
    select(
      "route",
      "Exact route",
      ["Any", "/invoices/{id}", "/healthz", "/invoices/410"],
      "Any",
    ),
    select(
      "revision",
      "Revision",
      [
        "Any",
        ...new Set([
          ctx.scope.revision,
          telemetry(ctx).revision,
          ...Object.keys(ctx.state.traffic),
        ]),
      ],
      "Any",
    ),
    text("search", "Search log messages", "", { optional: true }),
    toggle("matchCase", "Match case"),
    toggle("wholeWord", "Whole word"),
    select(
      "sourceState",
      "Fixture source response",
      ["ready", "denied", "delayed", "failed"],
      "ready",
    ),
  ];
}
function matching(ctx, entries, filters) {
  if (!ctx.scope.deployed) return [];
  const search = filters.matchCase
    ? filters.search
    : filters.search?.toLowerCase();
  const word =
    search && filters.wholeWord
      ? new RegExp(
          "(?<![\\p{L}\\p{N}_])" +
            RegExp.escape(search) +
            "(?![\\p{L}\\p{N}_])",
          "u",
        )
      : null;
  return entries.filter((entry) => {
    const message = filters.matchCase
      ? entry.message
      : entry.message.toLowerCase();
    return (
      entry.age <= Number(filters.period) &&
      (filters.domain === "Any" || entry.domain === filters.domain) &&
      (filters.access === "Any" ||
        (entry.status &&
          Boolean(entry.blocked) === (filters.access === "Blocked"))) &&
      (filters.source === "Any" || entry.source === filters.source) &&
      (filters.severity === "Any" || severityOf(entry) === filters.severity) &&
      (filters.status === "Any" ||
        statusClass(entry.status) === filters.status) &&
      (filters.route === "Any" ||
        (entry.route ?? entry.path) === filters.route) &&
      (filters.revision === "Any" ||
        (!entry.missingRevision &&
          telemetry(ctx).revision === filters.revision)) &&
      (!search || (word ? word.test(message) : message.includes(search)))
    );
  });
}
function entryRows(ctx, entries) {
  return entries
    .toSorted((a, b) => a.age - b.age)
    .map((entry) =>
      row(
        entry.id,
        {
          Time: new Date(
            telemetry(ctx).capturedAt - entry.age * 60_000,
          ).toISOString(),
          Source: entry.source,
          Severity: severityOf(entry),
          Message: entry.message,
        },
        {
          details: {
            providerId: entry.providerId ?? null,
            revision: entry.missingRevision ? null : telemetry(ctx).revision,
            revisionEvidence: entry.missingRevision
              ? "No provider label"
              : "Fixture provider label",
            cluster: null,
            correlation: entry.correlation ?? null,
            route: entry.route ?? null,
            path: entry.path ?? null,
            status: entry.status ?? null,
          },
        },
      ),
    );
}
function queryFacts(ctx, f) {
  const end = telemetry(ctx).capturedAt;
  return {
    ...scopeFacts(ctx),
    Start: new Date(end - Number(f.period) * 60_000).toISOString(),
    End: new Date(end).toISOString(),
    Domain: f.domain,
    Access: f.access,
    Source: f.source,
    Severity: f.severity,
    Route: f.route,
    "Response class": f.status,
    Revision: f.revision,
    Search: f.search
      ? (f.matchCase ? "Case-sensitive" : "Case-insensitive") +
        (f.wholeWord ? " whole word" : " substring")
      : "None",
  };
}
function query(ctx, filters) {
  const failures = {
    denied: ["failed", "The source denied access to this service's logs."],
    delayed: [
      "unknown",
      "The source has not completed this window. Retry before drawing conclusions.",
    ],
    failed: [
      "failed",
      "The source could not return logs. Retry without changing scope.",
    ],
  };
  const failure = failures[filters.sourceState];
  const entries = failure
    ? []
    : matching(ctx, records, filters).toSorted((a, b) => a.age - b.age);
  const pages = Math.max(1, Math.ceil(entries.length / 4));
  const page = Math.min(pages, Math.trunc(filters.page ?? 1));
  const links = [
    ...(filters.source === "Request"
      ? [
          {
            ...launch("Return to scoped requests", "filter-requests", {
              period: filters.period,
              domain: filters.domain,
              access: filters.access,
              sort: filters.status !== "Any" ? filters.status : "5XX",
            }),
            view: "requests",
          },
        ]
      : []),
    ...(page > 1
      ? [launch("Newer entries", "query-logs", { ...filters, page: page - 1 })]
      : []),
    ...(page < pages
      ? [launch("Older entries", "query-logs", { ...filters, page: page + 1 })]
      : []),
    ...(page > 1
      ? [launch("Latest entries", "query-logs", { ...filters, page: 1 })]
      : []),
  ];
  return inspect(
    "Scoped log results",
    failure?.[1] ??
      (entries.length
        ? filters.route === "/invoices/410"
          ? "The application route label is unavailable. Matches use only the exact literal path."
          : "Check each entry for label-based revision attribution."
        : !ctx.scope.deployed
          ? "No deployment has emitted logs in this environment."
          : "The source returned no matches in the selected window."),
    {
      ...(failure ? { status: failure[0] } : {}),
      facts: { ...queryFacts(ctx, filters), Page: page + " of " + pages },
      links,
      sections: [
        section(
          "Matching entries",
          entryRows(ctx, entries.slice((page - 1) * 4, page * 4)),
          {
            empty: failure?.[1] ?? "No matching entries.",
          },
        ),
      ],
    },
  );
}
const readOnly = { roles: readers, readOnly: true };
function logs(ctx) {
  const fields = logFields(ctx);
  const defaults = Object.fromEntries(
    fields.map(({ key, value }) => [key, value]),
  );
  return {
    id: "logs",
    group: "Observability",
    title: "Logs",
    description:
      "Investigate request, application, queue and command records in the selected service.",
    facts: queryFacts(ctx, defaults),
    sections: query(ctx, defaults).sections,
    links: query(ctx, defaults).links,
    actions: [
      action(
        "query-logs",
        "Filter logs",
        "Apply the service, revision, time and message filters shown in review.",
        fields,
        (values) => query(ctx, values),
        {
          ...readOnly,
          preview: (values) => ({
            target: ctx.scope.resource,
            summary: "Search only this service's fixture logs.",
            changes: queryFacts(ctx, values),
            warnings:
              values.route === "/invoices/410"
                ? [
                    "Route attribution is unavailable. Only the literal path will match.",
                  ]
                : [],
          }),
        },
      ),
      action(
        "inspect-log-stream",
        "Inspect and pause live tail",
        "Replay a fixture stream interruption and recover from an overlapping history query.",
        [
          ...fields,
          select(
            "stream",
            "Stream checkpoint",
            ["Recover overlap", "Start", "Pause", "Reconnect"],
            "Recover overlap",
          ),
        ],
        (values) => {
          if (values.sourceState !== "ready") return query(ctx, values);
          const selected = matching(ctx, records, values);
          const { stream, ...filter } = values;
          const streamLink = (name, step) =>
            launch(name, "inspect-log-stream", { ...filter, stream: step });
          if (
            stream === "Start" ||
            stream === "Pause" ||
            stream === "Reconnect"
          ) {
            const checkpoint = selected
              .toSorted((a, b) => a.age - b.age)
              .slice(0, 3);
            return inspect(
              "Live tail: " + stream,
              stream === "Reconnect"
                ? "Tail suppression reported. Recover the overlapping time window before treating the feed as complete."
                : "The scoped checkpoint retains the current time window and filters.",
              {
                facts: {
                  ...queryFacts(ctx, values),
                  Boundary: checkpoint.length
                    ? entryRows(ctx, checkpoint).at(-1).cells.Time
                    : "No records",
                  Stream: stream === "Start" ? "Running fixture" : "Paused",
                },
                links:
                  stream === "Start"
                    ? [
                        streamLink("Pause tail", "Pause"),
                        streamLink("Simulate interruption", "Reconnect"),
                      ]
                    : [streamLink("Resume from overlap", "Recover overlap")],
                sections: [
                  section("Checkpoint entries", entryRows(ctx, checkpoint)),
                ],
              },
            );
          }
          const received = selected.slice(0, 3).reverse();
          const seen = new Set();
          const recovered = [
            ...received.filter((record) => record.providerId),
            ...selected,
          ].filter((record) => {
            if (!record.providerId) return true;
            if (seen.has(record.providerId)) return false;
            seen.add(record.providerId);
            return true;
          });
          return inspect(
            "Live tail paused",
            "A simulated suppression interrupted the stream. Recovered the overlap with historical results. Unattributed records are retained and continuity is uncertain.",
            {
              facts: {
                ...queryFacts(ctx, values),
                Boundary: "Scoped historical overlap",
                Continuity: "Uncertain",
              },
              links: [
                streamLink("Pause recovered tail", "Pause"),
                launch("View historical results", "query-logs", filter),
              ],
              sections: [
                section("Recovered entries", entryRows(ctx, recovered)),
              ],
            },
          );
        },
        readOnly,
      ),
    ],
  };
}
function requestRows(ctx, values) {
  const selected = matching(ctx, requests, {
    ...values,
    source: "Any",
    severity: "Any",
    status: "Any",
    route: "Any",
    revision: "Any",
  });
  const grouped = Map.groupBy(selected, (entry) => entry.route ?? entry.path);
  const data = [...grouped].map(([path, entries]) => {
    const counts = Object.fromEntries(
      statuses
        .slice(1)
        .map((code) => [
          code,
          entries.filter((r) => statusClass(r.status) === code).length,
        ]),
    );
    const p95 = entries.map((r) => r.latency).sort((a, b) => a - b)[
      Math.ceil(entries.length * 0.95) - 1
    ];
    const filters = {
      period: values.period,
      domain: values.domain,
      access: values.access,
      source: "Request",
      route: path,
      status: counts["5XX"] ? "5XX" : "Any",
    };
    return {
      counts,
      p95,
      item: row(
        path,
        {
          Path: path,
          "2XX": String(counts["2XX"]),
          "3XX": String(counts["3XX"]),
          "4XX": String(counts["4XX"]),
          "5XX": String(counts["5XX"]),
          Total: String(entries.length),
          P95: p95 + " ms",
        },
        {
          links: [
            {
              ...launch("Open request logs", "query-logs", filters),
              view: "logs",
            },
          ],
          details: {
            match: entries[0].route
              ? "Exact structured route label"
              : "Exact literal path",
          },
        },
      ),
    };
  });
  data.sort((a, b) =>
    values.sort === "P95"
      ? b.p95 - a.p95
      : b.counts[values.sort] - a.counts[values.sort],
  );
  return [
    section(
      "Paths",
      data.map(({ item }) => item),
      { empty: "No requests in this window." },
    ),
  ];
}
export function trafficViews(ctx) {
  const defaultRequest = {
    period: "60",
    domain: "App",
    access: "Allowed",
    sort: "5XX",
  };
  return [
    {
      id: "requests",
      group: "Observability",
      title: "Requests",
      description:
        "Compare status classes and latency, then inspect matching logs.",
      facts: {
        ...scopeFacts(ctx),
        Window: "Last hour",
        Domain: "App",
        Access: "Allowed",
        Sort: "5XX",
      },
      sections: requestRows(ctx, defaultRequest),
      actions: [
        action(
          "filter-requests",
          "Filter requests",
          "Recalculate the path table from the current service's fixture requests.",
          [
            select("period", "Time window", periods, "60"),
            select("domain", "Domain", ["Any", "App", "Preview"], "App"),
            select(
              "access",
              "Request access",
              ["Any", "Allowed", "Blocked"],
              "Allowed",
            ),
            select(
              "sort",
              "Sort descending",
              [...statuses.slice(1), "P95"],
              "5XX",
            ),
          ],
          (values) =>
            inspect(
              "Filtered paths",
              "Counts and P95 reflect the selected fixture rows.",
              {
                facts: {
                  ...scopeFacts(ctx),
                  Window: values.period + " minutes",
                  Domain: values.domain,
                  Access: values.access,
                  Sort: values.sort,
                },
                sections: requestRows(ctx, values),
                links: [go("Return to requests", "requests")],
              },
            ),
          readOnly,
        ),
      ],
    },
    logs(ctx),
  ];
}
