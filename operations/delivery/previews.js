import { createHash } from "node:crypto";
import {
  action,
  ensure,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";

const validBranch = (branch) =>
  typeof branch === "string" &&
  /^[\w.-]+(?:\/[\w.-]+)*$/.test(branch) &&
  !branch.includes("..") &&
  !branch.split("/").some((part) => part === ".");
const lifetime = (rule) => rule.lifetime ?? "72";
const expiry = (rule) => lifetime(rule) + " hours after creation";
const isEnabled = (rule) => rule.enabled !== false;
const rulesFor = (d) => [...Object.entries(d.rules), ["default", d.rule]];
const matchingRule = (d, branch) =>
  rulesFor(d)
    .filter(
      ([, rule]) =>
        isEnabled(rule) &&
        (branch === rule.branch || branch.startsWith(rule.branch + "/")),
    )
    .sort(([, a], [, b]) => b.branch.length - a.branch.length)[0];

export function previews(ctx, d, running) {
  const { scope } = ctx;
  const clock = ctx.state.runtime.clock;
  const events = (d.pullRequests ??= {});
  const getRule = (name) => {
    const rule =
      name === "default"
        ? d.rule
        : Object.hasOwn(d.rules, name) && d.rules[name];
    ensure(rule, "Preview rule not found.", 404);
    return rule;
  };
  function create(pr, ruleName, hostname, origin) {
    running();
    ensure(
      d.openPrs.includes(pr),
      "Choose an eligible open pull request.",
      409,
    );
    ensure(
      ["pending", "ready", "failed"].includes(hostname),
      "Choose a valid hostname outcome.",
    );
    ensure(
      !d.previews.some((p) => p.pr === pr),
      "Preview already exists.",
      409,
    );
    const rule = getRule(ruleName);
    const p = {
      pr,
      rule: ruleName,
      origin,
      baseline: scope.revision,
      expiresAt: new Date(
        clock + Number(lifetime(rule)) * 3600000,
      ).toISOString(),
      database: rule.database,
      compute: rule.compute,
      sockets: rule.sockets,
      email: rule.email,
      cache: rule.cache,
      storage: rule.storage,
      secret: rule.secret,
      monitoring: rule.monitoring,
      autoDelete: rule.autoDelete,
      base:
        "https://pr-" +
        pr +
        "-" +
        createHash("sha256")
          .update(JSON.stringify([scope.project, scope.id, scope.resource, pr]))
          .digest("hex")
          .slice(0, 16) +
        ".preview.example.test",
      wildcard: rule.wildcard,
      hostname: rule.wildcard ? hostname : "disabled",
    };
    d.previews.push(p);
    scope.previews = d.previews.length;
    events[pr] = {
      ...events[pr],
      status: origin + " preview",
      rule: ruleName,
      baseline: p.baseline,
      expiresAt: p.expiresAt,
    };
    return p;
  }

  const policyDetails = (ruleName, rule) => ({
    Rule: ruleName,
    Baseline: scope.revision,
    Expiry: expiry(rule),
    "On close": rule.autoDelete ? "Remove preview" : "Retain until expiry",
    Database: rule.database,
    Cache: rule.cache,
    Storage: rule.storage,
    "Linked secret": rule.secret,
  });
  function decide({ pr, branch, outcome }, retry = false) {
    ensure(
      typeof pr === "string" && /^[1-9]\d{0,8}$/.test(pr),
      "Enter a positive pull request number.",
    );
    const previous = events[pr];
    if (retry) {
      ensure(
        previous?.status === "Setup failed" && d.openPrs.includes(pr),
        "Only an open, failed preview can retry.",
        409,
      );
      branch = previous.branch;
    } else {
      ensure(validBranch(branch), "Enter a valid source branch.");
      ensure(
        ["ready", "failed"].includes(outcome),
        "Choose a valid setup outcome.",
      );
      if (previous?.branch)
        ensure(
          previous.branch === branch,
          "This pull request belongs to a different branch.",
          409,
        );
      if (previous || d.openPrs.includes(pr))
        return {
          duplicate: true,
          summary: d.openPrs.includes(pr)
            ? "Duplicate event. This pull request is already open."
            : "This pull request is closed. The event was ignored.",
        };
      ensure(
        Object.keys(events).length < 200,
        "This fixture has reached its pull request limit.",
        409,
      );
    }
    const matched = matchingRule(d, branch);
    if (!matched) {
      ensure(
        !retry,
        "No active rule matches. Restore a matching rule before retrying.",
        409,
      );
      return {
        summary:
          "No active rule matches this branch. The pull request stays available for manual enrollment.",
      };
    }
    running();
    ensure(
      scope.deployed && scope.revision !== "Not deployed",
      "Deploy the baseline before opening an automatic preview.",
      409,
    );
    const [name, rule] = matched;
    return {
      name,
      summary:
        outcome === "failed"
          ? "Record a failed setup. Retry after correcting the failure."
          : "Create an isolated preview from the current environment.",
      changes: { "Source branch": branch, ...policyDetails(name, rule) },
    };
  }
  function processEvent(v, retry = false) {
    const plan = decide(v, retry);
    if (plan.duplicate) return result("Event ignored", plan.summary);
    const { pr } = v;
    if (!retry) {
      d.openPrs.push(pr);
      events[pr] = { branch: v.branch, status: "Manual enrollment available" };
    }
    if (!plan.name) return result("No automatic preview", plan.summary);
    if (v.outcome === "failed") {
      Object.assign(events[pr], {
        status: "Setup failed",
        rule: plan.name,
        baseline: scope.revision,
      });
      return result(
        "Preview setup failed",
        "The pull request remains open. Retry setup after correcting the failure.",
        { status: "partial", facts: plan.changes },
      );
    }
    const p = create(pr, plan.name, "pending", "Automatic");
    return result(
      "Automatic preview created",
      "The preview uses the selected rule and its captured cleanup policy.",
      { facts: { ...plan.changes, Expires: p.expiresAt, Base: p.base } },
    );
  }
  const previewPrs = d.previews.map((p) => p.pr);
  const openPreviewPrs = previewPrs.filter((pr) => d.openPrs.includes(pr));
  const wildcardPrs = d.previews.filter((p) => p.wildcard).map((p) => p.pr);
  const noPreviews = previewPrs.length
    ? undefined
    : "No preview environments exist.";
  const noOpenPreviews =
    noPreviews ||
    (openPreviewPrs.length
      ? undefined
      : "No previews have an open pull request.");
  const closablePrs = d.openPrs.filter(
    (pr) => events[pr] || previewPrs.includes(pr),
  );
  const failedPrs = closablePrs.filter(
    (pr) => events[pr]?.status === "Setup failed",
  );
  const expired = d.previews
    .filter((p) => Date.parse(p.expiresAt) <= clock)
    .map((p) => p.pr);
  const actions = [
    action(
      "configure-preview",
      "Configure preview automation",
      "Choose a branch filter and settings for new previews.",
      [
        text("branch", "Branch filter", d.rule.branch),
        toggle("wildcard", "Enable one-level wildcard HTTPS", d.rule.wildcard),
        toggle("autoDelete", "Delete on pull request close", d.rule.autoDelete),
      ],
      (v) => {
        ensure(validBranch(v.branch), "Enter a valid branch filter.");
        ensure(
          typeof v.wildcard === "boolean" && typeof v.autoDelete === "boolean",
          "Choose valid preview settings.",
        );
        d.rule = { ...d.rule, ...v };
        return result(
          "Preview rule saved",
          "Existing previews retain their hostname settings.",
        );
      },
    ),
    action(
      "create-preview-rule",
      "Add preview automation",
      "Choose isolated replication and hostname settings for a new automation.",
      [
        text("name", "Rule name", "experiments"),
        text("branch", "Branch filter", "feature"),
        select(
          "database",
          "Database",
          ["new scale-to-zero", "new", "shared", "none"],
          "new scale-to-zero",
        ),
        select(
          "compute",
          "Compute",
          ["scale-to-zero", "current"],
          "scale-to-zero",
        ),
        select("sockets", "WebSockets", ["none", "new", "shared"], "none"),
        select("email", "Email", ["disabled", "sink"], "disabled"),
        select("cache", "Cache", ["new", "shared", "none"], "new"),
        select("storage", "Object storage", ["new", "shared", "none"], "none"),
        select(
          "secret",
          "Linked secret reference",
          ["none", "service-token-ref"],
          "none",
        ),
        select(
          "monitoring",
          "Error monitoring",
          ["inherit", "enabled", "disabled"],
          "inherit",
        ),
        toggle("wildcard", "Enable wildcard HTTPS", false),
        toggle("autoDelete", "Delete on close", true),
      ],
      (v) => {
        ensure(
          /^[a-z][a-z0-9-]{1,30}$/.test(v.name) &&
            v.name !== "default" &&
            !d.rules[v.name],
          "Choose a unique rule name.",
        );
        ensure(validBranch(v.branch), "Enter a valid branch filter.");
        ensure(
          ["new scale-to-zero", "new", "shared", "none"].includes(v.database) &&
            typeof v.wildcard === "boolean" &&
            typeof v.autoDelete === "boolean",
          "Choose valid replication settings.",
        );
        const { compute, sockets, email } = v;
        ensure(
          ["scale-to-zero", "current"].includes(compute) &&
            ["none", "new", "shared"].includes(sockets) &&
            ["disabled", "sink"].includes(email),
          "Choose valid preview resource settings.",
        );
        const { cache, storage, secret, monitoring } = v;
        ensure(
          ["new", "shared", "none"].includes(cache) &&
            ["new", "shared", "none"].includes(storage) &&
            ["none", "service-token-ref"].includes(secret) &&
            ["inherit", "enabled", "disabled"].includes(monitoring),
          "Choose valid preview resource settings.",
        );
        d.rules[v.name] = {
          ...v,
          cache,
          storage,
          secret,
          monitoring,
          compute,
          sockets,
          email,
        };
        return result(
          "Preview automation created",
          "New previews use this rule; linked secrets remain explicit references.",
        );
      },
    ),

    action(
      "set-preview-policy",
      "Set preview policy",
      "Enable matching pull requests and choose when new previews expire. Manual enrollment remains available.",
      [
        select("rule", "Automation", ["default", ...Object.keys(d.rules)]),
        toggle("enabled", "Create previews automatically", isEnabled(d.rule)),
        select(
          "lifetime",
          "Preview lifetime",
          ["24", "72", "168"].map((value) => ({
            value,
            label: value + " hours",
          })),
          lifetime(d.rule),
        ),
      ],
      ({ rule, enabled, lifetime }) => {
        ensure(
          typeof enabled === "boolean" &&
            ["24", "72", "168"].includes(lifetime),
          "Choose a valid preview policy.",
        );
        Object.assign(getRule(rule), { enabled, lifetime });
        return result(
          "Preview policy saved",
          "Existing previews keep their captured expiry and cleanup settings.",
        );
      },
      {
        preview: (v) => ({
          changes: {
            "Previous automation": isEnabled(getRule(v.rule))
              ? "Enabled"
              : "Disabled",
            "Previous lifetime": expiry(getRule(v.rule)),
          },
        }),
      },
    ),
    action(
      "simulate-pull-request",
      "Simulate pull request",
      "Open a fixture pull request. The most specific enabled branch or branch folder wins. Named rules take precedence over the default on a tie.",
      [
        text("pr", "Pull request number", "64"),
        text("branch", "Source branch", "feature/invoices"),
        select("outcome", "Setup outcome", ["ready", "failed"]),
      ],
      (v) => processEvent(v),
      { preview: (v) => decide(v) },
    ),
    action(
      "retry-preview",
      "Retry preview setup",
      "Recheck the active automation and baseline for a failed pull request.",
      [select("pr", "Failed pull request", failedPrs)],
      (v) => processEvent(v, true),
      {
        disabled: failedPrs.length
          ? undefined
          : "No failed preview setups to retry.",
        preview: (v) => decide(v, true),
      },
    ),
    action(
      "expire-previews",
      "Clean up expired previews",
      "Remove only previews past their lifetime on the sandbox schedule clock.",
      [],
      () => {
        ensure(expired.length, "No previews have expired.", 409);
        for (const pr of expired) events[pr].status = "Expired and removed";
        d.previews = d.previews.filter((p) => !expired.includes(p.pr));
        scope.previews = d.previews.length;
        return result(
          "Expired previews removed",
          "Pull requests stay available for manual enrollment until closed.",
          { facts: { "Removed previews": expired.join(", ") } },
        );
      },
      {
        destructive: true,
        disabled: expired.length ? undefined : "No previews have expired.",
        preview: () => ({ changes: { "Expired pull requests": expired } }),
      },
    ),
    action(
      "create-preview",
      "Create preview",
      "Enroll an open pull request, including outside the branch filter.",
      [
        select(
          "pr",
          "Open pull request",
          d.openPrs,
          d.openPrs.includes("42") ? "42" : d.openPrs[0],
        ),
        select(
          "rule",
          "Automation",
          ["default", ...Object.keys(d.rules)],
          "default",
        ),
        select(
          "hostname",
          "Wildcard setup",
          ["pending", "ready", "failed"],
          "pending",
        ),
      ],
      (v) => {
        create(v.pr, v.rule, v.hostname, "Manual");
        return result(
          "Preview created",
          "Base hostname remains available independently of wildcard setup.",
        );
      },
      { preview: (v) => ({ changes: policyDetails(v.rule, getRule(v.rule)) }) },
    ),
    action(
      "set-preview-host",
      "Update wildcard readiness",
      "Record certificate and DNS readiness. The preview must have wildcard HTTPS enabled at creation.",
      [
        select("pr", "Pull request", wildcardPrs),
        select(
          "outcome",
          "Hostname state",
          ["pending", "ready", "failed"],
          "pending",
        ),
      ],
      (v) => {
        const p = d.previews.find((x) => x.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(
          p.wildcard,
          "Wildcard was not enabled when this preview was created.",
          409,
        );
        ensure(
          ["pending", "ready", "failed"].includes(v.outcome),
          "Choose a valid hostname state.",
        );
        if (p.hostname !== v.outcome) {
          delete p.tenant;
          delete p.deeperStatus;
          delete p.review;
        }
        p.hostname = v.outcome;
        return result(
          "Hostname state updated",
          `Wildcard setup is ${p.hostname}; the base URL remains available.`,
        );
      },
      {
        disabled:
          noPreviews ||
          (wildcardPrs.length
            ? undefined
            : "No previews were created with wildcard HTTPS enabled."),
      },
    ),
    action(
      "verify-preview-host",
      "Verify preview hostname",
      "Record synthetic HTTPS and tenant routing evidence. Tenant and deeper checks require a ready wildcard hostname.",
      [
        select("pr", "Pull request", previewPrs),
        select("host", "Hostname", ["base", "tenant", "deeper"], "base"),
        select("outcome", "Reachability", ["ready", "failed"], "ready"),
      ],
      (v) => {
        const p = d.previews.find((x) => x.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(
          ["base", "tenant", "deeper"].includes(v.host) &&
            ["ready", "failed"].includes(v.outcome),
          "Choose valid evidence.",
        );
        if (v.host !== "base")
          ensure(
            p.wildcard && p.hostname === "ready",
            "Wildcard hostname is pending or unavailable.",
            409,
          );
        let detail;
        if (v.host === "deeper") {
          detail =
            v.outcome === "ready"
              ? "Unexpectedly reachable"
              : "Correctly refused";
          p.deeperStatus = detail;
          if (v.outcome === "ready") p.review ||= "Escalate deeper hostname";
          else delete p.review;
        } else {
          detail =
            v.outcome === "ready" ? "HTTPS verified" : "Verification failed";
          if (v.host === "tenant") p.tenant = detail;
          else p.baseStatus = detail;
        }
        return result("Preview hostname checked", detail);
      },
      { disabled: noPreviews },
    ),
    action(
      "update-preview",
      "Update preview",
      "Simulate a push to an open pull request.",
      [select("pr", "Open pull request", openPreviewPrs)],
      (v) => {
        running();
        const p = d.previews.find((p) => p.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(d.openPrs.includes(v.pr), "Pull request is closed.", 409);
        p.pushes = (p.pushes || 0) + 1;
        return result(
          "Preview updated",
          `Push ${p.pushes} built for pull request ${p.pr}.`,
        );
      },
      { disabled: noOpenPreviews },
    ),
    action(
      "close-preview",
      "Close preview",
      "Simulate pull request closure and cleanup.",
      [select("pr", "Open pull request", closablePrs)],
      ({ pr }) => {
        ensure(d.openPrs.includes(pr), "Pull request is closed.", 409);
        const p = d.previews.find((x) => x.pr === pr);
        ensure(p || events[pr], "Preview not found.", 404);
        d.openPrs = d.openPrs.filter((x) => x !== pr);
        if (p?.autoDelete) d.previews = d.previews.filter((x) => x.pr !== pr);
        scope.previews = d.previews.length;
        const status = !p
          ? "Closed without a preview"
          : p.autoDelete
            ? "Preview removed"
            : "Preview retained by policy";
        events[pr] = { ...events[pr], status };
        return result("Pull request closed", status + ".");
      },
      {
        disabled: closablePrs.length ? undefined : noOpenPreviews,
        preview: ({ pr }) => {
          const p = d.previews.find((x) => x.pr === pr);
          return {
            changes: {
              Cleanup: !p
                ? "No preview to remove"
                : p.autoDelete
                  ? "Remove preview"
                  : "Retain until " + p.expiresAt,
            },
          };
        },
      },
    ),
  ];
  if (!d.openPrs.length)
    actions.find((a) => a.id === "create-preview").disabled =
      "No eligible open pull requests.";
  const sections = [
    section(
      "Preview automation rules",
      rulesFor(d).map(([name, rule]) =>
        row(name, {
          Rule: name,
          Branch: rule.branch,
          Automatic: isEnabled(rule) ? "Enabled" : "Disabled",
          Expiry: expiry(rule),
          Database: rule.database,
          Wildcard: rule.wildcard ? "Enabled" : "Disabled",
        }),
      ),
    ),
    section(
      "Pull request events",
      Object.entries(events).map(([pr, event]) =>
        row(
          pr,
          {
            PR: pr,
            Branch: event.branch || "Manual",
            Rule: event.rule || "None",
            Outcome: event.status,
          },
          { details: { ...event, open: d.openPrs.includes(pr) } },
        ),
      ),
      { empty: "No pull request events yet." },
    ),
    section(
      "Preview environments",
      d.previews.map((p) =>
        row(
          p.pr,
          {
            PR: p.pr,
            Base: p.base,
            Wildcard: p.wildcard ? "Enabled" : "Disabled",
            Hostname: p.hostname,
          },
          {
            details: {
              inheritance: "Baseline resources",
              configuration: "Preview-only configuration",
              rule: p.rule,
              origin: p.origin,
              baseline: p.baseline,
              expiresAt: p.expiresAt,
              cleanup: expired.includes(p.pr)
                ? "Due for cleanup"
                : p.autoDelete
                  ? "Remove on close or expiry"
                  : "Retain until expiry",
              database: p.database,
              compute: p.compute,
              sockets: p.sockets,
              email: p.email,
              secrets: p.secret,
              cache: p.cache,
              storage: p.storage,
              monitoring: p.monitoring,
              limit: "One hostname level",
              tenant: p.tenant || "Not checked",
              baseStatus: p.baseStatus || "Available",
              deeperStatus: p.deeperStatus || "Not checked",
              review: p.review || "None",
              pushes: p.pushes || 0,
            },
          },
        ),
      ),
      { empty: "No previews." },
    ),
  ];
  return { actions, sections };
}
