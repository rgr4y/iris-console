import {
  action,
  ensure,
  inspect,
  launch,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { scopeFacts } from "./traffic.js";

const statuses = ["Open", "Closed", "Pending deploy", "Ignored"];
const base = [
  [
    "invoice-timeout",
    "Invoice upstream timed out",
    "UpstreamTimeout",
    "GATEWAY_TIMEOUT",
    "Queue",
  ],
  [
    "invoice-retry",
    "Invoice retry timed out",
    "UpstreamTimeout",
    "GATEWAY_TIMEOUT",
    "Request",
  ],
  [
    "billing-command",
    "Reconciliation failed",
    "CommandExitError",
    "EXIT_1",
    "Command",
  ],
];
function issueData(ctx) {
  const obs = (ctx.state.observability ??= {});
  const state = (obs.issues ??= {
    enabled: ctx.scope.project === "notarydash",
    groups: [],
  });
  if (ctx.scope.deployed && !state.groups.length)
    state.groups = base.map(([id, title, exception, code, source], index) => ({
      id,
      title,
      exception,
      code,
      source,
      status: "Open",
      occurrences: [
        occurrence(ctx, source, id + "-1", Date.now() - (index + 1) * 300_000),
      ],
      activity: [],
    }));
  return state;
}
function occurrence(ctx, source, id, time = Date.now()) {
  return {
    id,
    source,
    time: new Date(time).toISOString(),
    revision: ctx.scope.revision,
    correlation: source === "Queue" ? "invoice-test-184" : null,
    exit: source === "Command" ? 1 : null,
    commit: source === "Queue" ? null : "fixture-source-" + ctx.scope.revision,
    sample:
      source === "Queue"
        ? null
        : source === "Request"
          ? "InvoiceController.js"
          : "ReconcileInvoices.js",
    affected: source === "Request" ? "sample-request-a" : null,
  };
}
function effective(group, ctx) {
  const { latestReady } = ctx.state;
  return group.status === "Pending deploy" &&
    Boolean(ctx.scope.deployed) &&
    latestReady &&
    group.pendingRelease !== undefined &&
    group.pendingRelease !== latestReady
    ? "Closed"
    : group.status;
}
function activity(ctx, entry, change) {
  entry.activity.push({
    at: new Date().toISOString(),
    actor: ctx.role,
    change,
  });
}
export function issueView(ctx) {
  const { enabled, groups } = issueData(ctx);
  let actions = [];
  const visible = groups.filter(({ mergedInto }) => !mergedInto);
  const groupFields = () =>
    select(
      "issue",
      "Issue group",
      visible.map(({ id, title }) => ({ value: id, label: title })),
    );
  function lookup(issue) {
    const group = visible.find(({ id }) => id === issue);
    ensure(group, "Choose an issue group in this environment.", 403);
    return group;
  }
  const merged = (entry) =>
    groups.filter(({ mergedInto }) => mergedInto === entry.id);
  const occurrences = (entry) => [
    ...entry.occurrences,
    ...merged(entry).flatMap((child) => child.occurrences),
  ];
  if (enabled && visible.length)
    actions = [
      action(
        "inspect-occurrences",
        "Inspect occurrences",
        "Read sanitized occurrence and issue activity records.",
        [groupFields()],
        ({ issue }) => {
          const entry = lookup(issue);
          const observed = occurrences(entry).toSorted((a, b) =>
            a.time.localeCompare(b.time),
          );
          return inspect(
            entry.title,
            "Inspect each occurrence for available source frames and affected-user evidence. Deployment labels are fixture attribution.",
            {
              facts: {
                ...scopeFacts(ctx),
                First: observed[0].time,
                Last: observed.at(-1).time,
                "Merged groups": String(merged(entry).length),
                "Affected users":
                  String(
                    new Set(
                      observed.map(({ affected }) => affected).filter(Boolean),
                    ).size,
                  ) + " known; unattributed occurrences remain",
              },
              sections: [
                section(
                  "Occurrences",
                  observed.map((item) =>
                    row(
                      item.id,
                      {
                        Time: item.time,
                        Trigger: item.source,
                        Revision: item.revision,
                      },
                      {
                        links: [
                          launch(
                            "Inspect this occurrence",
                            "inspect-issue-occurrence",
                            { occurrence: item.id },
                          ),
                        ],
                        details: {
                          correlation: item.correlation,
                          exitCode: item.exit,
                          commit: item.commit,
                          sourceFrame: item.sample,
                          affectedUser: item.affected,
                        },
                      },
                    ),
                  ),
                ),
                section(
                  "Activity",
                  entry.activity.map((event, index) =>
                    row(index, {
                      Time: event.at,
                      Actor: event.actor,
                      Change: event.change,
                    }),
                  ),
                  { empty: "No recorded changes." },
                ),
              ],
            },
          );
        },
        { readOnly: true, roles: readers },
      ),
      action(
        "change-issue-state",
        "Change issue state",
        "Update the selected group without changing occurrence history.",
        [groupFields(), select("status", "Status", statuses)],
        ({ issue, status }) => {
          const entry = lookup(issue);
          activity(ctx, entry, effective(entry, ctx) + " → " + status);
          entry.status = status;
          entry.pendingRelease =
            status === "Pending deploy" ? ctx.state.latestReady : undefined;
          return result(
            "Issue state updated",
            "Read-back confirms the selected state in this environment.",
            { facts: { State: effective(entry, ctx) } },
          );
        },
      ),
      action(
        "record-issue-recurrence",
        "Simulate issue recurrence",
        "Append a sanitized occurrence to an existing exception group.",
        [groupFields()],
        ({ issue }) => {
          const entry = lookup(issue);
          const prior = effective(entry, ctx);
          entry.occurrences.push(
            occurrence(
              ctx,
              entry.source,
              entry.id + "-" + (entry.occurrences.length + 1),
            ),
          );
          if (prior === "Closed") entry.status = "Open";
          activity(
            ctx,
            entry,
            prior === "Closed"
              ? "Closed → Open on recurrence"
              : "Occurrence recorded",
          );
          return result(
            "Occurrence recorded",
            "The comparable exception stayed in the existing group.",
            {
              facts: {
                State: effective(entry, ctx),
                Occurrences: String(occurrences(entry).length),
              },
            },
          );
        },
      ),
      action(
        "merge-issues",
        "Merge issue groups",
        "Combine groups with matching exception class and code while retaining each history.",
        [
          groupFields(),
          select(
            "candidate",
            "Related issue",
            visible.map(({ id, title }) => ({ value: id, label: title })),
            visible[1]?.id,
          ),
        ],
        ({ issue, candidate }) => {
          const target = lookup(issue);
          const child = lookup(candidate);
          ensure(
            target !== child &&
              target.exception === child.exception &&
              target.code === child.code &&
              !merged(child).length,
            "Choose a separate matching group without merged children.",
            409,
          );
          child.mergedInto = target.id;
          activity(ctx, target, "Merged " + child.id);
          return result(
            "Issue groups merged",
            "Read-back retains all original occurrences and the original group identity.",
            { facts: { Occurrences: String(occurrences(target).length) } },
          );
        },
      ),
      action(
        "unmerge-issues",
        "Unmerge issue groups",
        "Restore original issue groups with their retained history.",
        [groupFields()],
        ({ issue }) => {
          const entry = lookup(issue);
          const children = merged(entry);
          ensure(children.length, "This group has no merged issues.", 409);
          for (const child of children) delete child.mergedInto;
          activity(
            ctx,
            entry,
            "Restored " + children.map(({ id }) => id).join(", "),
          );
          return result(
            "Original issues restored",
            "Each group has its own occurrence history again.",
          );
        },
      ),
    ];
  else if (!enabled)
    actions = [
      action(
        "enable-fixture-issues",
        "Enable simulated issues",
        "Enable fixture issue tracking only for this environment.",
        [],
        () => {
          issueData(ctx).enabled = true;
          return result(
            "Issue tracking enabled",
            "Read-back confirms fixture tracking in this environment.",
          );
        },
      ),
    ];
  if (enabled && visible.length)
    actions.unshift(
      action(
        "inspect-issue-occurrence",
        "Inspect an occurrence",
        "Read sanitized trigger details and source provenance for one scoped exception.",
        [
          select(
            "occurrence",
            "Occurrence",
            visible.flatMap((group) =>
              occurrences(group).map((item) => ({
                value: item.id,
                label: group.title + " · " + item.time,
              })),
            ),
          ),
          select("frame", "Frame extent", [
            "Selected frame",
            "Surrounding lines",
          ]),
        ],
        ({ occurrence, frame }) => {
          const item = visible
            .flatMap(occurrences)
            .find(({ id }) => id === occurrence);
          ensure(
            item,
            "This occurrence is unavailable in the selected environment.",
            403,
          );
          const sourceRows = !item.commit
            ? []
            : [
                ...(frame === "Surrounding lines"
                  ? [
                      row("11", {
                        Line: "11",
                        Source: "const received = await exchangeFixture()",
                      }),
                    ]
                  : []),
                row("12", {
                  Line: "12",
                  Source: "if (!received.ok) throw new FixtureOperationError()",
                }),
                ...(frame === "Surrounding lines"
                  ? [
                      row("13", {
                        Line: "13",
                        Source: "return received.metadata",
                      }),
                    ]
                  : []),
              ];
          return inspect(
            "Sanitized occurrence",
            "Synthetic frame text is tied to the fixture deployment that produced this occurrence.",
            {
              facts: {
                ...scopeFacts(ctx),
                Time: item.time,
                Revision: item.revision,
                Trigger: item.source,
                Commit: item.commit ?? "Unavailable",
                "Affected users": item.affected
                  ? "1 synthetic user"
                  : "Unknown",
              },
              sections: [
                section("Trigger context", [
                  row(
                    item.id,
                    {
                      Trigger: item.source,
                      Attribution:
                        item.source === "Queue"
                          ? "Queue default · fixture correlation"
                          : item.source === "Command"
                            ? "Scheduler · fixture exit metadata"
                            : "Request · fixture route label",
                    },
                    {
                      details: {
                        correlation: item.correlation,
                        exitCode: item.exit,
                        affectedUser: item.affected,
                        payload: "Redacted",
                      },
                    },
                  ),
                ]),
                section(item.sample ?? "Source frame", sourceRows, {
                  empty: "Source or commit attribution is unavailable.",
                }),
              ],
            },
          );
        },
        { readOnly: true, roles: readers },
      ),
      action(
        "filter-issue-groups",
        "Filter issue groups",
        "Filter scoped issue history by status, time and known issue name.",
        [
          select("status", "Issue state", ["All", ...statuses]),
          select("window", "Time window", ["15", "60", "1440"], "60"),
          select("issue", "Search fixture groups", [
            { value: "all", label: "All issue titles" },
            ...visible.map(({ id, title }) => ({ value: id, label: title })),
          ]),
        ],
        ({ status, window, issue }) => {
          const matching = visible.filter(
            (entry) =>
              (issue === "all" || issue === entry.id) &&
              (status === "All" || effective(entry, ctx) === status) &&
              occurrences(entry).some(
                ({ time }) =>
                  Date.now() - Date.parse(time) <= Number(window) * 60_000,
              ),
          );
          return inspect(
            "Filtered issue groups",
            "Only issue groups with a matching occurrence in the selected time window are shown.",
            {
              sections: [
                section(
                  "Issue groups",
                  matching.map((entry) =>
                    row(
                      entry.id,
                      {
                        Issue: entry.title,
                        Status: effective(entry, ctx),
                      },
                      {
                        links: [
                          launch("Inspect occurrences", "inspect-occurrences", {
                            issue: entry.id,
                          }),
                        ],
                      },
                    ),
                  ),
                  { empty: "No matching issues." },
                ),
              ],
            },
          );
        },
        { readOnly: true, roles: readers },
      ),
    );
  return {
    id: "issues",
    group: "Observability",
    title: "Issues",
    description:
      "Correlate grouped errors with sanitized occurrences and the serving release.",
    ...(enabled
      ? {}
      : { notice: "Issue tracking is disabled for this environment." }),
    facts: { ...scopeFacts(ctx), Tracking: enabled ? "Enabled" : "Disabled" },
    sections: [
      section(
        "Issue groups",
        enabled
          ? visible.map((entry) =>
              row(
                entry.id,
                {
                  Issue: entry.title,
                  Exception: entry.exception,
                  Occurrences: String(occurrences(entry).length),
                  "Merged groups": String(merged(entry).length),
                },
                {
                  status: effective(entry, ctx),
                  links: [
                    launch("Inspect occurrences", "inspect-occurrences", {
                      issue: entry.id,
                    }),
                  ],
                },
              ),
            )
          : [],
      ),
    ],
    actions,
  };
}
