import {
  action,
  admin,
  ensure,
  inspect,
  go,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { scopeFacts } from "./traffic.js";

const categories = {
  Organization: [
    "Identity and access",
    "Resource alerts",
    "Maintenance",
    "Edge warnings",
    "Spend and payments",
    "Weekly summary",
  ],
  Application: [
    "Application changes",
    "Environment changes",
    "Automation changes",
  ],
  Environment: [
    "Network and TLS",
    "Workload health",
    "Issues",
    "Deployments",
    "Commands",
    "Scheduled commands",
  ],
};
const levels = Object.keys(categories);
const dispositions = ["Inherit", "All", "Failures", "Never"];
const channels = ["Platform alerts", "Operations triage"];
const readOnly = { readOnly: true, roles: readers };
const category = (name) =>
  select("category", "Event category", categories[name]);

function scopedRules(ctx) {
  return (ctx.org.observabilityPreferences ??= {
    personal: {},
    slack: {},
    removed: [],
    connection: "Disconnected",
  });
}

function tree(ctx, channel) {
  const state = scopedRules(ctx);
  if (channel === "slack") return state.slack;
  return (state.personal[ctx.role] ??= {});
}
function keys(ctx) {
  return [
    "organization",
    "application:" + ctx.scope.app,
    "environment:" + ctx.scope.id,
  ];
}
function effective(ctx, channel, level, event) {
  const preferences = tree(ctx, channel);
  const hierarchy = keys(ctx)
    .slice(0, levels.indexOf(level) + 1)
    .reverse();
  for (const key of hierarchy) {
    const lookup = preferences[key];
    const value = lookup?.[event] ?? lookup?.default;
    if (value && value !== "Inherit") return { value, source: key };
  }
  return {
    value:
      channel === "email" && ["Deployments", "Commands"].includes(event)
        ? "Failures"
        : "Never",
    source: "Fixture default",
  };
}
function rows(ctx, transport) {
  const keysByLevel = keys(ctx);
  const preferences = tree(ctx, transport);
  return levels.map((level, index) => {
    const items = categories[level].map((event) => {
      const rule = effective(ctx, transport, level, event);
      return row(event, {
        Category: event,
        Choice: preferences[keysByLevel[index]]?.[event] ?? "Inherit",
        Effective: rule.value,
        Source: rule.source,
      });
    });
    const mixed = new Set(items.map(({ cells }) => cells.Effective)).size > 1;
    return section(level, items, {
      description: mixed
        ? "Mixed effective settings"
        : "Uniform effective settings",
    });
  });
}
function editRule(ctx, transport, level, values) {
  const selected = tree(ctx, transport);
  const key = keys(ctx)[levels.indexOf(level)];
  const rules = (selected[key] ??= {});
  if (values.delivery === "Inherit") delete rules[values.category];
  else rules[values.category] = values.delivery;
  const rule = effective(
    ctx,
    transport,
    level,
    values.category === "default" ? "Unspecified category" : values.category,
  );
  return result(
    "Preference saved",
    "Read-back confirmed the effective category setting in this scope.",
    {
      facts: {
        ...scopeFacts(ctx),
        Level: level,
        Effective: rule.value,
        Source: rule.source,
      },
      sections: rows(ctx, transport),
    },
  );
}
function actions(ctx, transport) {
  return levels.map((level) =>
    action(
      "set-" + transport + "-" + level.toLowerCase() + "-rules",
      "Set " +
        level.toLowerCase() +
        " " +
        (transport === "email" ? "email" : "Slack") +
        " rules",
      "Set the default or category override for this level. Inherit removes the local override.",
      [
        select("category", "Event category", [
          { value: "default", label: "Default for this level" },
          ...categories[level],
        ]),
        select("delivery", "Outcome delivery rule", dispositions),
      ],
      (values) => editRule(ctx, transport, level, values),
      { roles: transport === "email" ? readers : admin },
    ),
  );
}
function preview(ctx, level, event, outcome, transport) {
  const state = scopedRules(ctx);
  const rule = effective(ctx, transport, level, event);
  const channel = {
    Organization: state.channel,
    Application: state.appChannels?.[ctx.scope.app] ?? state.channel,
    Environment:
      state.envChannels?.[ctx.scope.id] ??
      state.appChannels?.[ctx.scope.app] ??
      state.channel,
  }[level];
  const delivery =
    rule.value === "All" ||
    (rule.value === "Failures" && outcome === "Failure");
  if (transport === "email")
    return {
      label: delivery ? "Would send" : "Suppressed",
      rule,
      channel: "Personal email",
    };
  if (state.connection !== "Connected")
    return { label: state.connection, rule, channel: channel ?? "Unselected" };
  if (!channel || state.removed.includes(channel))
    return {
      label: "Destination unavailable",
      rule,
      channel: channel ?? "Unselected",
    };
  return { label: delivery ? "Would send" : "Suppressed", rule, channel };
}
function previewFields() {
  return [
    select("level", "Scope level", levels),
    ...levels.map((level) => ({
      ...category(level),
      key: level.toLowerCase(),
      when: { key: "level", value: level },
    })),
    select("outcome", "Event outcome", ["Success", "Failure"]),
  ];
}
export function preferenceViews(ctx) {
  const state = scopedRules(ctx);
  const email = {
    id: "personal-notifications",
    group: "Observability",
    title: "Personal notifications",
    description:
      "Inspect inherited email rules and mixed category settings for the simulated identity.",
    facts: scopeFacts(ctx),
    sections: rows(ctx, "email"),
    actions: [
      ...actions(ctx, "email"),
      action(
        "preview-personal-event",
        "Preview email event",
        "Resolve a test event through the selected scope and outcome rules.",
        previewFields(),
        (values) => {
          const evaluation = preview(
            ctx,
            values.level,
            values[values.level.toLowerCase()],
            values.outcome,
            "email",
          );
          return inspect(
            "Personal email preview",
            "The fixture evaluates the recipient rule without sending email.",
            {
              facts: {
                ...scopeFacts(ctx),
                Delivery: evaluation.label,
                Rule: evaluation.rule.value,
                Source: evaluation.rule.source,
              },
            },
          );
        },
        readOnly,
      ),
    ],
  };
  const slack = {
    id: "shared-slack-routing",
    group: "Observability",
    title: "Shared Slack routing",
    description:
      "Review shared event categories, channels and delivery attempts across organization, application and environment.",
    facts: { ...scopeFacts(ctx), Connection: state.connection },
    links: [go("Inspect integrations", "integrations")],
    sections: [
      section(
        "Destinations",
        channels.map((channel) =>
          row(channel, {
            Channel: channel,
            Status: state.removed.includes(channel) ? "Removed" : "Available",
          }),
        ),
      ),
      section(
        "Effective destinations",
        levels.map((level) =>
          row(level, {
            Level: level,
            Destination: preview(
              ctx,
              level,
              categories[level][0],
              "Success",
              "slack",
            ).channel,
          }),
        ),
      ),
      ...rows(ctx, "slack"),
    ],
    actions: [
      ...actions(ctx, "slack"),
      action(
        "set-shared-slack-channels",
        "Set destinations",
        "Set the organization channel and application and environment overrides.",
        [
          select(
            "organization",
            "Organization channel",
            channels,
            state.channel,
          ),
          select(
            "application",
            "Application channel",
            ["Inherit", ...channels],
            state.appChannels?.[ctx.scope.app],
          ),
          select(
            "environment",
            "Environment channel",
            ["Inherit", ...channels],
            state.envChannels?.[ctx.scope.id],
          ),
        ],
        ({ organization, application, environment }) => {
          ensure(
            state.connection === "Connected",
            "Connect or reauthorize the Slack fixture first.",
            409,
          );
          ensure(
            [organization, application, environment].every(
              (name) => !state.removed.includes(name),
            ),
            "Choose destinations that are available.",
            409,
          );
          state.channel = organization;
          state.appChannels ??= {};
          state.envChannels ??= {};
          if (application === "Inherit")
            delete state.appChannels[ctx.scope.app];
          else state.appChannels[ctx.scope.app] = application;
          if (environment === "Inherit") delete state.envChannels[ctx.scope.id];
          else state.envChannels[ctx.scope.id] = environment;
          return result(
            "Routing saved",
            "Read-back confirmed the selected destination hierarchy.",
          );
        },
        {
          roles: admin,
          ...(state.connection === "Connected"
            ? {}
            : { disabled: "Connect or reauthorize the Slack fixture first." }),
        },
      ),
      action(
        "manage-shared-slack",
        "Manage workspace",
        "Simulate connection, revocation, reauthorization or destination availability.",
        [
          select("change", "Change", [
            "Connect",
            "Revoke",
            "Reauthorize",
            "Remove destination",
            "Restore destination",
          ]),
          select("remove", "Destination", channels, undefined, {
            when: { key: "change", value: "Remove destination" },
          }),
          select("restore", "Destination", channels, undefined, {
            when: { key: "change", value: "Restore destination" },
          }),
        ],
        ({ change, remove, restore }) => {
          if (change === "Connect" || change === "Reauthorize")
            state.connection = "Connected";
          else if (change === "Revoke")
            state.connection = "Reauthorization required";
          else if (remove && !state.removed.includes(remove))
            state.removed.push(remove);
          else if (restore)
            state.removed = state.removed.filter((name) => name !== restore);
          return result(
            "Workspace state updated",
            "Read-back confirmed the simulated workspace or destination state.",
          );
        },
        { roles: admin },
      ),
      action(
        "test-shared-slack-event",
        "Test Slack event routing",
        "Evaluate category and destination rules and simulate a test receipt.",
        [
          ...previewFields(),
          select("receipt", "Fixture receipt", [
            "Received",
            "Delayed",
            "Rejected",
          ]),
        ],
        (values) => {
          const evaluated = preview(
            ctx,
            values.level,
            values[values.level.toLowerCase()],
            values.outcome,
            "slack",
          );
          const wouldSend = evaluated.label === "Would send";
          const status = !wouldSend
            ? "inspected"
            : { Received: "verified", Delayed: "pending", Rejected: "failed" }[
                values.receipt
              ];
          return result(
            "Test event outcome",
            wouldSend
              ? "Fixture receipt: " + values.receipt + "."
              : "The fixture did not attempt delivery.",
            {
              status,
              facts: {
                ...scopeFacts(ctx),
                Delivery: evaluated.label,
                Destination: evaluated.channel,
                Rule: evaluated.rule.value,
                Source: evaluated.rule.source,
              },
            },
          );
        },
        { roles: admin },
      ),
    ],
  };
  return [email, slack];
}
