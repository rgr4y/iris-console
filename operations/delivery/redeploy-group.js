import { artifactPackage, packageIssue } from "./packages.js";
import { captureReleasePaths } from "./release-paths.js";
import { createHash } from "node:crypto";
import { deployedWeb } from "../runtime/web.js";
import {
  action,
  ensure,
  go,
  manage,
  now,
  result,
  row,
  section,
  select,
  toggle,
  number,
} from "../../server/lab/kit.js";

const label = "iris-redeploy";
const digest = (value) =>
  "sha256:" + createHash("sha256").update(value).digest("hex");
const activeRelease = (value) =>
  ["Queued", "Building", "Preparing", "Deploying", "Unknown"].includes(
    value.status,
  );

export function redeployGroup(ctx, delivery) {
  const { scope, state } = ctx;
  const group = (delivery.redeployGroup ??= {
    targets: [],
    runs: [],
    secondary: {},
  });
  const prefix =
    "projects/" + scope.project + "/locations/" + scope.region + "/services/";
  const name = scope.resource.slice(prefix.length);
  const primary = {
    name,
    resource: scope.resource,
    project: scope.project,
    region: scope.region,
    environment: scope.id,
    labels: { [label]: "true" },
    primary: true,
  };
  const secondary =
    scope.id === "nd-dev" && scope.project === "notarydash"
      ? [
          {
            ...primary,
            primary: false,
            name: "notarydash-www",
            resource: prefix + "notarydash-www",
          },
        ]
      : [];
  group.serviceConfig ??= {};
  const inventory = [primary, ...secondary].map((target) => {
    const config = group.serviceConfig[target.resource];
    return {
      ...target,
      labels: { [label]: config?.eligible === false ? "false" : "true" },
      configuration: {
        "Request timeout (seconds)":
          config?.timeout ??
          (target.primary && state.runtime
            ? deployedWeb(ctx, state.runtime).capacity.timeout
            : 300),
      },
    };
  });
  const candidates = inventory.filter(
    (target) =>
      target.resource === prefix + target.name &&
      target.project === scope.project &&
      target.region === scope.region &&
      target.environment === scope.id &&
      target.labels[label] === "true",
  );
  const identity = (target) =>
    [
      target.resource,
      target.project,
      target.region,
      target.environment,
      target.labels[label],
    ].join("|");
  const included = (target) => group.targets.includes(identity(target));
  const choose = (values) =>
    candidates.filter((target, i) => values["target" + i] === true);
  function authorize() {
    ensure(
      !ctx.member && manage.includes(ctx.role),
      "This workload group is outside your role.",
      403,
    );
  }
  function plan(outcome) {
    authorize();
    ensure(
      scope.deployed && scope.status !== "Stopped",
      "Deploy and start this environment first.",
      409,
    );
    ensure(
      !delivery.releases.some(activeRelease),
      "A deployment is already in progress.",
      409,
    );
    ensure(group.targets.length, "Choose at least one labeled service.", 409);
    const selected = candidates.filter(included);
    ensure(
      selected.length === group.targets.length,
      "A saved service identity or label changed. Review targets again.",
      409,
    );
    ensure(
      ["healthy", "unhealthy"].includes(outcome),
      "Select a valid health check.",
    );
    const items = selected.map((target) => {
      if (target.primary) {
        const source = delivery.releases.find(
          (entry) =>
            entry.revision === scope.revision && entry.status === "Deployed",
        );
        ensure(
          source?.image,
          "The serving service has no verified artifact.",
          409,
        );
        const issue = packageIssue(delivery, artifactPackage(source));
        ensure(!issue, issue, 409);
        return {
          target,
          source,
          containers: [{ name: "application", image: source.image }],
          traffic: { ...state.traffic },
          revision: target.name + "-sim-" + (delivery.serial + 1),
        };
      }
      const current = group.secondary[target.resource];
      const revision = current?.revision ?? target.name + "-fixture-1";
      return {
        target,
        source: { revision },
        containers: [
          { name: "website", image: digest(target.resource + "/website") },
          { name: "proxy", image: digest(target.resource + "/proxy") },
        ],
        traffic: { [revision]: 100 },
        revision: target.name + "-group-" + ((current?.serial ?? 0) + 2),
      };
    });
    for (const item of items) {
      ensure(
        Object.values(item.traffic).reduce(
          (sum, percent) => sum + percent,
          0,
        ) === 100,
        "The configured traffic split could not be verified.",
        409,
      );
      item.nextTraffic = { ...item.traffic };
      const share = item.nextTraffic[item.source.revision] ?? 0;
      ensure(share > 0, "The source revision is no longer serving.", 409);
      delete item.nextTraffic[item.source.revision];
      if (share) item.nextTraffic[item.revision] = share;
    }
    return items;
  }
  const configure = action(
    "configure-redeploy-group",
    "Choose redeploy targets",
    "Save an explicit list of labeled Cloud Run services for this environment.",
    candidates.map((target, i) =>
      toggle("target" + i, target.name, included(target)),
    ),
    (values) => {
      authorize();
      group.targets = choose(values).map(identity);
      return result(
        "Redeploy group saved",
        "Saved targets apply only to this environment.",
      );
    },
    {
      preview: (values) => ({
        target: scope.resource,
        changes: {
          Before: candidates.filter(included).map((target) => target.resource),
          After: choose(values).map((target) => target.resource),
          Label: label + "=true",
        },
      }),
    },
  );
  const run = action(
    "redeploy-saved-group",
    "Redeploy saved group",
    "Reuse each serving service's immutable images and check health before changing traffic.",
    [select("outcome", "Simulated health check", ["healthy", "unhealthy"])],
    ({ outcome }) => {
      const items = plan(outcome);
      const healthy = outcome === "healthy";
      for (const item of items) {
        const { target, source, revision, nextTraffic, containers } = item;
        if (target.primary) {
          delivery.serial++;
          const webSnapshot = state.runtime
            ? structuredClone(deployedWeb(ctx, state.runtime))
            : undefined;
          if (webSnapshot)
            webSnapshot.capacity.timeout =
              target.configuration["Request timeout (seconds)"];
          delivery.releases.unshift({
            commit: source.commit,
            image: source.image,
            artifactPackage: artifactPackage(source),
            secret: source.secret,
            ...captureReleasePaths(source.path, delivery.storedPaths, source.path),
            branch: source.branch,
            config: structuredClone(source.config ?? delivery.appliedConfig),
            pipeline: structuredClone(
              source.pipeline ?? delivery.appliedPipeline,
            ),
            webSnapshot,
            secretReferences: structuredClone(source.secretReferences),
            revision,
            origin: source.revision,
            trigger: "Saved redeploy group",
            build: "Skipped (reused artifact)",
            status: healthy ? "Deployed" : "Failed",
            traffic: healthy ? "Routed" : "Not routed",
            post: healthy ? "Succeeded" : "Failed",
            reason: healthy ? "" : "Revision health check failed",
            pending: [],
            serviceConfiguration: target.configuration,
          });
          state.latestBuilt = revision;
          if (healthy) {
            scope.revision = revision;
            scope.deployed = now();
            state.latestReady = revision;
            state.traffic = nextTraffic;
          }
        } else {
          const current = group.secondary[target.resource];
          group.secondary[target.resource] = {
            serial: (current?.serial ?? 0) + 1,
            revision: healthy ? revision : source.revision,
          };
        }
        group.runs.unshift({
          service: target.name,
          revision,
          source: source.revision,
          containers,
          configuration: target.configuration,
          healthy,
        });
      }
      group.runs.splice(30);
      return result(
        healthy
          ? "Redeploy group verified"
          : "Redeploy group failed health checks",
        healthy
          ? "All selected fixture revisions passed health checks."
          : "Previous revisions still receive traffic.",
        {
          status: healthy ? "verified" : "partial",
          sections: [
            section(
              "Revision results",
              items.map((item) =>
                row(item.revision, {
                  Service: item.target.name,
                  Revision: item.revision,
                  Health: healthy ? "Verified" : "Failed",
                }),
              ),
            ),
          ],
        },
      );
    },
    {
      disabled: group.targets.length
        ? undefined
        : "Choose labeled services in Redeploy groups.",
      preview: ({ outcome }) => ({
        target: scope.resource,
        changes: {
          Targets: plan(outcome).map((item) => ({
            Service: item.target.resource,
            "Origin revision": item.source.revision,
            "New revision": item.revision,
            Containers: item.containers,
            "Service configuration": item.target.configuration,
            "Current traffic": item.traffic,
            "Traffic after health check":
              outcome === "healthy" ? item.nextTraffic : item.traffic,
          })),
          "Saved staged changes": "Retained",
        },
        warnings: [
          "Each new revision gets only the share of traffic from its source revision after verification. Other shares remain assigned to their existing revisions.",
        ],
      }),
    },
  );
  const providerEdit = action(
    "simulate-redeploy-service-edit",
    "Simulate service configuration change",
    "Change the service's fixture configuration or eligibility outside the pending change queue.",
    [
      select(
        "service",
        "Service",
        inventory.map((target) => ({
          value: target.resource,
          label: target.name,
        })),
      ),
      number("timeout", "Request timeout (seconds)", 300, 1, 3600),
      toggle("eligible", "Keep eligible for group redeploy", true),
    ],
    (values) => {
      ensure(
        !ctx.member && ctx.role === "admin",
        "Administrator access required.",
        403,
      );
      const target = inventory.find(
        ({ resource }) => resource === values.service,
      );
      ensure(target, "Select a service in the current environment.");
      ensure(
        Number.isInteger(values.timeout),
        "Enter a whole number of seconds.",
      );
      group.serviceConfig[target.resource] = {
        timeout: values.timeout,
        eligible: values.eligible,
      };
      return result(
        "Service configuration updated",
        "The fixture service was updated directly. Pending Iris settings are retained.",
      );
    },
    {
      roles: ["admin"],
      preview: (values) => {
        const target = inventory.find(
          ({ resource }) => resource === values.service,
        );
        ensure(target, "Select a service in the current environment.");
        return {
          target: target.resource,
          changes: {
            Before: { ...target.configuration, [label]: target.labels[label] },
            After: {
              "Request timeout (seconds)": values.timeout,
              [label]: String(values.eligible),
            },
          },
        };
      },
    },
  );
  return {
    id: "redeploy-groups",
    title: "Redeploy groups",
    group: "Settings",
    description:
      "Choose labeled services in this environment and redeploy their serving images together.",
    roles: manage,
    notice:
      group.targets.length !== candidates.filter(included).length
        ? "A saved target is no longer eligible. Review the group before redeploying."
        : undefined,
    links: [go("Deployments", "deployments")],
    sections: [
      section(
        "Labeled services",
        candidates.map((target) =>
          row(target.resource, {
            Service: target.name,
            Label: label + "=true",
            Group: included(target) ? "Included" : "Excluded",
          }),
        ),
      ),
      section(
        "Recent group redeployments",
        group.runs.map((run) =>
          row(
            run.revision,
            {
              Service: run.service,
              Revision: run.revision,
              Health: run.healthy ? "Verified" : "Failed",
            },
            { details: run },
          ),
        ),
        { empty: "No group redeployments." },
      ),
    ],
    actions: [configure, run, providerEdit],
  };
}
