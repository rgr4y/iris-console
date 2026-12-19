import {
  action,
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
  text,
} from "../../server/lab/kit.js";
const money = (cents) => "$" + (cents / 100).toFixed(2);
const finance = ["finance", "admin"];
const op = (id, title, description, fields, run, extra) =>
  action(id, title, description, fields, run, { roles: finance, ...extra });
const categories = ["All", "Databases", "Caches", "Buckets", "WebSockets"];
const statusOptions = ["Current", "Delayed", "Loading", "Cleared"];
const time = (from, ms) => new Date(Date.parse(from) - ms).toISOString();
const month = (from, offset) => {
  const d = new Date(from);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - offset, 1))
    .toISOString()
    .slice(0, 7);
};
const invoiceActions = ({ scope: s }, account) => [
  op(
    "billing-handoff",
    "Open billing handoff",
    "Confirm the delegated account and owner before opening any real billing system.",
    [
      select("account", "Billing account", [account]),
      select("topic", "Topic", [
        "Invoice history",
        "Billing profile",
        "Payment method",
        "Plan management",
      ]),
    ],
    (v) => {
      ensure(v.account === account, "Wrong account.", 403);
      return inspect(
        "Billing owner handoff",
        "Use the billing owner’s verified account for payment or subscription changes. No external session was opened.",
        {
          facts: {
            Account: account,
            Project: s.project,
            Topic: v.topic,
            Owner: "Finance administrator",
          },
        },
      );
    },
    { readOnly: true },
  ),
  op(
    "preview-subscription",
    "Compare plans",
    "Review illustrative monthly costs. No subscription or payment is submitted.",
    [
      select("plan", "Plan", ["Team", "Business", "Enterprise"]),
      text("discount", "Example discount code", "", {
        optional: true,
        description: "Use PILOT10 for the 10% sandbox example.",
      }),
    ],
    (v) => {
      ensure(
        !v.discount || v.discount === "PILOT10",
        "Choose the example discount or leave the field blank.",
      );
      const [base, features] = {
        Team: [2900, "Core observations"],
        Business: [8900, "Private networking and support"],
        Enterprise: [19900, "Support, private networking and SSO"],
      }[v.plan];
      const total = base - (v.discount ? Math.round(base / 10) : 0);
      return inspect(
        "Plan comparison",
        "Illustration only. Assumes a full month beginning today, with no taxes or prior balance.",
        {
          facts: {
            Account: account,
            Current: "Team",
            Proposed: v.plan,
            Capabilities: features,
            Discount: money(base - total),
            "Monthly total": money(total),
            "Due today": money(total),
          },
          sections: [
            section(
              "Monthly price examples",
              [
                "Team · $29 · Core",
                "Business · $89 · Private networking",
                "Enterprise · $199 · SSO",
              ].map((x) => row(x, { Plan: x })),
            ),
          ],
        },
      );
    },
    { readOnly: true },
  ),
];
function forecast(s) {
  const custom = { when: { key: "scenario", value: "Custom" } };
  const scenarios = {
    "Quiet preview": [60, 1, 1, 10, 0, 0],
    "Growing application": [380, 2, 4, 50, 1, 1],
    "Always on": [730, 4, 8, 100, 2, 2],
    "Worker heavy": [520, 2, 4, 60, 1, 5],
  };
  return {
    id: "forecast",
    group: "Billing",
    title: "Cost estimate",
    roles: ["admin", "operator", "finance"],
    description:
      "Explore a monthly forecast before provisioning. Rates are illustrative inputs in USD. Check current regional prices with the provider.",
    facts: {
      Region: s.region,
      Window: "730 hours",
      Source: "Example rates only",
      Exclusions: "Free tiers, network, taxes and commitments",
    },
    sections: [
      section(
        "Example assumptions",
        Object.entries(scenarios).map(
          ([name, [hours, cpu, ram, storage, cache, workers]]) =>
            row(
              name,
              {
                Scenario: name,
                Active: hours + " h",
                Web: cpu + " vCPU · " + ram + " GiB",
                Workers: String(workers),
              },
              {
                details: {
                  storageGiB: storage,
                  cacheGiB: cache,
                  asleepHours: 730 - hours,
                },
                links: [
                  launch("Estimate", "estimate-month", { scenario: name }),
                ],
              },
            ),
        ),
      ),
    ],
    actions: [
      op(
        "estimate-month",
        "Estimate workload",
        "Change the example rates to model your inputs. Worker hours follow the application. Database and storage remain allocated while sleeping.",
        [
          select("scenario", "Scenario", [...Object.keys(scenarios), "Custom"]),
          number("hours", "Awake hours", 250, 0, 730, custom),
          number("cpu", "vCPU", 1, 1, 16, custom),
          number("memory", "Memory in GiB", 2, 1, 64, custom),
          number("storage", "Storage in GiB", 25, 0, 100000, custom),
          number("cache", "Cache in GiB", 1, 0, 64, custom),
          number("workers", "Worker replicas", 1, 0, 100, custom),
          number("cpuRate", "Cents per vCPU hour", 9, 0, 1000),
          number("ramRate", "Cents per GiB hour", 1, 0, 1000),
          number("db", "Database per month in dollars", 18, 0, 100000),
          number("storageRate", "Cents per GiB month", 3, 0, 1000),
          number("cacheRate", "Cache dollars per GiB month", 12, 0, 10000),
        ],
        (v) => {
          const [hours, cpu, memory, storage, cache, workers] =
            v.scenario === "Custom"
              ? [v.hours, v.cpu, v.memory, v.storage, v.cache, v.workers]
              : scenarios[v.scenario];
          ensure(
            Number.isInteger(workers),
            "Choose a whole number of workers.",
          );
          const parts = {
            Application: Math.round(
              hours * (cpu * v.cpuRate + memory * v.ramRate),
            ),
            Workers: Math.round(hours * workers * (v.cpuRate + v.ramRate)),
            Database: Math.round(v.db * 100),
            Cache: Math.round(cache * v.cacheRate * 100),
            Storage: Math.round(storage * v.storageRate),
          };
          const total = Object.values(parts).reduce((a, x) => a + x, 0);
          return inspect(
            "Monthly forecast",
            "Each worker uses 1 vCPU and 1 GiB. Storage, cache and database are monthly allocations. This estimate does not affect billing.",
            {
              facts: {
                Forecast: money(total),
                Scenario: v.scenario,
                Region: s.region,
                Activity: hours + " h awake · " + (730 - hours) + " h sleeping",
                Web: cpu + " vCPU · " + memory + " GiB",
                Workers: String(workers),
                Storage: storage + " GiB",
                Cache: cache + " GiB",
                Rates:
                  v.cpuRate +
                  "¢/vCPU h · " +
                  v.ramRate +
                  "¢/GiB h · " +
                  v.storageRate +
                  "¢/GiB month storage · $" +
                  v.cacheRate +
                  "/GiB month cache",
              },
              sections: [
                section(
                  "Cost breakdown",
                  Object.entries(parts).map(([k, val]) =>
                    row(k, { Component: k, Forecast: money(val) }),
                  ),
                ),
              ],
            },
          );
        },
        { roles: ["admin", "operator", "finance"], readOnly: true },
      ),
    ],
    links: [
      {
        label: "Cloud Run pricing",
        href: "https://cloud.google.com/run/pricing",
      },
      {
        label: "Google Cloud calculator",
        href: "https://cloud.google.com/products/calculator",
      },
    ],
  };
}
export function billing(ctx, g) {
  const { scope: s, scopes } = ctx;
  if (!finance.includes(ctx.role)) return [forecast(s)];
  const account = "training-" + s.project;
  const clock = (g.clock ??= now());
  const periods = [0, 1, 2, 3].map((n) => month(clock, n));
  const current = periods[0];
  const event = (g.lastSpendEvent ??= {
    at: time(clock, 300000),
    threshold: "$100.00",
    project: s.project,
    account,
    period: current,
    reported: "$109.21",
  });
  const prefs = (g.reportFilters ??= {});
  const f = (prefs[ctx.actor] ??= {
    period: current,
    resource: "All",
    environment: "all",
    feed: "Current",
    application: "all",
  });
  const history = periods.indexOf(f.period);
  const available = !["Loading", "Cleared"].includes(f.feed);
  const cutoff = time(clock, (f.feed === "Delayed" ? 48 : 1) * 3600000);
  const bill = (g.limits ??= {
    limit: 100,
    response: "Alerts only",
    recipients: "Billing owners",
    eligibility: "Eligible",
    state: "Alerts only",
    notice: "No delivery yet",
  });
  const resources = [
    ["Databases", "mysql-main", "220 instance hours", 4700],
    ["Caches", "cache-main", "1 GiB · 730 hours", 1200],
    ["Buckets", "signing-files", "70 GiB months", 210],
    ["WebSockets", "realtime", "0 connection hours", 0],
    ["Databases", "archived-preview", "Removed · 15 hours", 135],
  ];
  const factor = [1, 1.25, 0.9, 0.75][history];
  const priced = (x) => Math.round(x * factor);
  const apps = scopes.flatMap((x) =>
    [
      ["App clusters", "2 replicas × 120 h", 2400],
      ["Workers", "1 replica × 80 h", 480],
      ["Managed queues", "0 tasks", 0],
    ].map(([group, units, cost]) => ({
      scope: x,
      group,
      units,
      cents:
        x.id === "nd-dev" || x.id === "ac-dev"
          ? priced(cost)
          : x.id === "nd-prod"
            ? priced(cost * 2)
            : 0,
    })),
  );
  const subtotal = (rows) => rows.reduce((sum, x) => sum + x.cents, 0);
  const gross =
    resources.reduce((sum, r) => sum + priced(r[3]), 0) +
    subtotal(apps) +
    priced(560);
  const appList = [
    ...new Map(scopes.map((x) => [x.appId, x.app])).entries(),
  ].map(([id, name]) => option(id, name));
  const scopeFilter = (x) =>
    (f.environment === "all" || x.id === f.environment) &&
    (f.application === "all" || x.appId === f.application);
  const itemized = apps.filter((a) => scopeFilter(a.scope));
  const activeFilters = [
    select("period", "Period", periods, f.period),
    select("resource", "Resource type", categories, f.resource),
    select(
      "application",
      "Application",
      [option("all", "All applications"), ...appList],
      f.application,
    ),
    select(
      "environment",
      "Environment",
      [
        option("all", "All environments"),
        ...scopes.map((x) => option(x.id, x.app + " · " + x.environment)),
      ],
      f.environment,
    ),
    select("feed", "Source status", statusOptions, f.feed),
  ];
  const noData =
    f.feed === "Loading"
      ? "Loading usage. Refresh the source to continue."
      : "No data in this interval. The invoice history is unchanged.";
  const usage = {
    id: "usage",
    group: "Billing",
    title: "Usage & credits",
    description:
      "Compare hourly usage estimates with credits on their own sync schedule. Filters change the breakdown only.",
    roles: finance,
    facts: {
      Account: account,
      Project: s.project,
      Period: f.period + (history === 0 ? " · Current" : " · Historical"),
      Freshness: f.feed + " · hourly · " + cutoff,
      Estimate: available ? money(gross) : "Unavailable",
      Credits: money(1500) + " · synced " + time(clock, 8 * 3600000),
      "Shared or unattributed": available ? money(priced(560)) : "Unavailable",
      Bandwidth: "18 GiB of 100 GiB allowance",
    },
    sections: [
      section(
        "Spend alert",
        [
          row(
            "historical",
            {
              Time: event.at,
              Threshold: event.threshold,
              Attribution: event.project,
              Observed: event.reported,
            },
            {
              details: event,
              links: [
                launch("Open alert period", "usage-filter", {
                  period: event.period,
                  application: "all",
                  environment: "all",
                  resource: "All",
                  feed: "Current",
                }),
              ],
            },
          ),
        ],
        {
          description:
            "The historical alert retains its original threshold and timestamp.",
        },
      ),
      section(
        "Resources",
        available
          ? resources
              .filter(([kind]) => f.resource === "All" || kind === f.resource)
              .map(([kind, name, units, cost]) =>
                row(
                  name,
                  {
                    Type: kind,
                    Resource: name,
                    Units: units,
                    Estimate: money(priced(cost)),
                  },
                  {
                    details: {
                      account,
                      project: s.project,
                      source: "Fixture billing export",
                      reportingMonth: f.period,
                      refreshed: cutoff,
                      resource: name,
                      removed: name === "archived-preview",
                      estimatedCents: priced(cost),
                    },
                  },
                ),
              )
          : [],
        {
          empty: noData,
          description: f.period + " · " + f.resource + " · Updated " + cutoff,
        },
      ),
      section(
        "Applications",
        available
          ? itemized.map((a) =>
              row(
                a.scope.id + a.group,
                {
                  Application: a.scope.app,
                  Environment: a.scope.environment,
                  Group: a.group,
                  Estimate: money(a.cents),
                },
                {
                  details: {
                    project: s.project,
                    environment: a.scope.id,
                    units: a.cents ? a.units : "No measured usage",
                    period: f.period,
                    refreshed: cutoff,
                    source: "Fixture billing export",
                    estimatedCents: a.cents,
                  },
                },
              ),
            )
          : [],
        {
          empty: available ? "No environment matches these filters." : noData,
          description:
            f.period +
            " · Updated " +
            cutoff +
            (available
              ? " · Selected subtotal " + money(subtotal(itemized))
              : ""),
        },
      ),
    ],
    links: [go("Spending limits", "limits"), go("Invoices", "invoices")],
    actions: [
      op(
        "usage-filter",
        "Filter usage",
        "Choose a reporting window, workload and data freshness.",
        activeFilters,
        (v) => {
          ensure(
            v.environment === "all" ||
              v.application === "all" ||
              scopes.some(
                (x) => x.id === v.environment && x.appId === v.application,
              ),
            "Choose an environment belonging to the application.",
          );
          prefs[ctx.actor] = { ...v };
          return result(
            "Report updated",
            v.period +
              " · " +
              v.feed +
              " · The alert remains a historical event.",
          );
        },
      ),
    ],
  };
  const limits = {
    id: "limits",
    group: "Billing",
    title: "Spending limits",
    roles: finance,
    description:
      "Simulate an alerts-only budget or a service cap. Nothing here can disable project billing. No provider policies are modified.",
    facts: {
      Project: s.project,
      Account: account,
      Period: current,
      Service: "Cloud Run",
      Source: "Illustrative gross estimated charges before credits",
      Limit: money(bill.limit * 100),
      Response: bill.response,
      Enforcement: bill.state,
      "Continuing costs": "Persistent storage and existing commitments",
      "Recovery owner": "Billing administrator",
      Notification: bill.notice,
      Eligibility: bill.eligibility,
    },
    sections: [
      section("Impact", [
        row(
          "scope",
          {
            Target: s.project + " / Cloud Run",
            Recipients: bill.recipients,
            Recovery: "Lift for this period or wait for the monthly reset",
          },
          {
            details: {
              inFlight: "Existing requests may finish",
              dataLag: "Estimates can arrive after the threshold",
              target: "One service in one project",
              fixedCostsContinue: true,
            },
          },
        ),
      ]),
    ],
    actions: [
      op(
        "billing-threshold",
        "Edit threshold",
        "A notified budget does not stop workloads. An eligible cap can block new Cloud Run usage within one project.",
        [
          number("limit", "Monthly USD", bill.limit, 1, 1000000),
          select(
            "response",
            "Cost response",
            ["Alerts only", "Service cap"],
            bill.response,
          ),
          select(
            "eligibility",
            "Service eligibility",
            ["Eligible", "Ineligible"],
            bill.eligibility,
          ),
          select(
            "recipients",
            "Recipients",
            ["Billing owners", "Finance and on-call"],
            bill.recipients,
          ),
        ],
        (v) => {
          ensure(
            v.response !== "Service cap" || v.eligibility === "Eligible",
            "This account or service is ineligible for enforcement.",
            409,
          );
          ensure(
            bill.state !== "Enforced",
            "Lift the current cap or reach a new period before changing the policy.",
            409,
          );
          Object.assign(bill, v, {
            state: v.response === "Alerts only" ? "Alerts only" : "Monitoring",
          });
          return result(
            "Budget policy saved",
            "Evaluate a gross forecast to rehearse policy behavior. No resources changed.",
          );
        },
        {
          preview: (v) => ({
            target: account + " / " + s.project + " / Cloud Run",
            changes: {
              "Gross basis": "Monthly service estimate before credits",
              "Recovery authorization": "Billing administrator",
              "Affected service": "Cloud Run",
              Impact:
                v.response === "Alerts only"
                  ? "Notification only"
                  : "New usage blocked after enforcement. Existing work, storage and commitments may continue.",
            },
            warnings: [
              "Estimates can be delayed. Actual spend can exceed the threshold.",
            ],
          }),
        },
      ),
      op(
        "test-budget-notice",
        "Test notification",
        "Simulate a delivery to the selected recipient group.",
        [
          select("delivery", "Delivery result", [
            "Delivered",
            "Delayed",
            "Rejected",
          ]),
        ],
        (v) => {
          bill.notice = v.delivery + " · " + bill.recipients;
          return result(
            "Test recorded",
            bill.notice + ". No real messages were sent.",
          );
        },
      ),
      op(
        "evaluate-limit",
        "Evaluate spend",
        "Replay a gross estimate for Cloud Run independently of invoice totals.",
        [
          number("gross", "Estimated service spend in USD", 125, 0, 1000000),
          select("feed", "Report freshness", ["Current", "Delayed"]),
        ],
        (v) => {
          if (v.feed === "Delayed")
            return result(
              "Waiting for a current estimate",
              "Existing enforcement is unchanged. Retry with fresh usage.",
              { status: "unknown" },
            );
          if (v.gross >= bill.limit)
            bill.notice = "Threshold reached · " + bill.recipients;
          if (
            bill.response === "Service cap" &&
            !["Lifted for this period", "Enforced"].includes(bill.state)
          )
            bill.state = v.gross >= bill.limit ? "Enforced" : "Monitoring";
          return result(
            "Budget evaluated",
            bill.state === "Enforced"
              ? "Block new usage in this rehearsal. In-flight requests may complete and fixed charges continue."
              : "Review alert delivery separately from enforcement.",
            {
              facts: {
                Enforcement: bill.state,
                Service: "Cloud Run",
                Gross: money(v.gross * 100),
              },
            },
          );
        },
      ),
      op(
        "recover-limit",
        "Rehearse recovery",
        "A lift is temporary. Provider recovery may take time after lifting.",
        [
          select("step", "Recovery", [
            "Lift for current period",
            "Next period",
          ]),
        ],
        (v) => {
          ensure(
            bill.response === "Service cap",
            "No service cap is configured.",
            409,
          );
          ensure(
            bill.state === "Enforced" || v.step === "Next period",
            "Only an enforced cap can be lifted.",
            409,
          );
          bill.state =
            v.step === "Next period"
              ? "Period reset"
              : "Lifted for this period";
          return result(
            bill.state,
            "Policy recovery recorded. Verify service availability before resuming work.",
          );
        },
        {
          disabled:
            bill.response === "Service cap"
              ? undefined
              : "Choose a service cap to test recovery.",
        },
      ),
    ],
    links: [
      go("Open usage", "usage"),
      {
        label: "Provider cap behavior",
        href: "https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps",
      },
    ],
  };
  const invoices = {
    id: "invoices",
    title: "Plan & invoices",
    group: "Billing",
    description:
      "Issued invoice fixtures are separate from estimates, prepaid credits and proposed plan changes.",
    roles: finance,
    facts: {
      Account: account,
      Plan: "Team",
      Project: s.project,
      "Billing profile": "Sandbox · USD",
    },
    sections: [
      section(
        "Invoice history",
        periods.slice(1).map((period, i) =>
          row(
            period,
            {
              Month: period,
              Invoice: account + "-" + period,
              Total: money([23748, 17834, 15032][i]),
              Status: "Issued",
            },
            {
              details: {
                source: "Example invoice",
                account,
                period,
                currency: "USD",
                taxIncluded: true,
              },
            },
          ),
        ),
      ),
    ],
    actions: invoiceActions(ctx, account),
    links: [go("Usage & credits", "usage"), go("Forecast costs", "forecast")],
  };
  return [usage, limits, invoices, forecast(s)];
}
