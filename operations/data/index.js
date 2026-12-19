import { randomUUID } from "node:crypto";
import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  option,
  readers,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";
import {
  initialize,
  items,
  options,
  permitted,
  readied,
  selected,
} from "./model.js";
import { databaseViews } from "./sql.js";
import { recovery } from "./recovery.js";
import { buckets } from "./storage.js";
import { connections } from "./connections.js";

function resources(ctx, d, local) {
  const s = ctx.scope;
  const list = items(d);
  const summary = (item) =>
    item.kind === "Database"
      ? item.storage + " GB"
      : item.kind === "Bucket"
        ? item.access
        : item.kind === "Cache"
          ? item.size + " GiB"
          : item.capacity + " connections";
  const links = {
    Database: "databases",
    Bucket: "buckets",
    Sockets: "realtime",
    Cache: "cache",
  };
  return {
    id: "resources",
    title: "Shared resources",
    group: "Data",
    description:
      "Check placement and consumers before linking this environment to an existing resource.",
    facts: {
      Identity: "runtime-" + s.id,
      "Pending attachment": local.plan?.resource ?? "None",
    },
    sections: ["Database", "Cache", "Bucket", "Sockets"].map((kind) =>
      section(
        kind,
        list
          .filter((x) => x.kind === kind)
          .map((r) =>
            row(
              r.name,
              {
                Resource: r.name,
                Region: r.region,
                Capacity: summary(r),
                Consumers:
                  permitted(ctx, r)
                    .map((x) => x.environment)
                    .join(", ") || "None",
              },
              {
                status: r.status,
                tone: r.status === "Ready" ? "success" : "warning",
                links: [
                  ...(kind === "Database"
                    ? [launch("Inspect", "db-open", { instance: r.name })]
                    : kind === "Bucket"
                      ? [launch("Inspect", "bucket-open", { name: r.name })]
                      : [go("Inspect", links[kind])]),
                  launch("Configure attachment", "dependency-stage", {
                    resource: r.name,
                  }),
                ],
              },
            ),
          ),
        { empty: "No authorized resources of this kind." },
      ),
    ),
    actions: [
      action(
        "resource-find",
        "Filter inventory",
        "List only the selected family and location.",
        [
          select("family", "Resource family", Object.keys(links)),
          select("region", "Region", ["us-west1", "us-east1", "asia-east1"]),
          select("access", "Service availability", [
            "Enabled",
            "Waitlisted",
            "Unknown",
          ]),
        ],
        (v) => {
          if (v.access !== "Enabled")
            return result(
              v.access,
              "Check access before treating this family as empty.",
              { status: "unknown" },
            );
          return inspect("Matching resources", s.project + " · " + v.region, {
            sections: [
              section(
                v.family,
                list
                  .filter((r) => r.kind === v.family && r.region === v.region)
                  .map((r) =>
                    row(r.name, {
                      Name: r.name,
                      Capacity: summary(r),
                      Status: r.status,
                    }),
                  ),
                { empty: "No matching resources in this region." },
              ),
            ],
          });
        },
        { roles: readers, readOnly: true },
      ),
      action(
        "dependency-stage",
        "Stage attachment",
        "Review placement and the exact identity before deploying. A staged change does not redirect existing clients.",
        [
          select("resource", "Resource", options(list)),
          select("mode", "Change", ["Attach", "Detach"]),
          select("access", "Workload permission", [
            "Read only",
            "Read and write",
          ]),
          toggle("share", "Confirm use of a shared resource"),
          select(
            "app",
            "Realtime application",
            d.sockets.apps.map((x) => x.name),
            undefined,
            { when: { key: "resource", value: d.sockets.name } },
          ),
        ],
        (v) => {
          const r = selected(list, v.resource);
          if (v.mode === "Attach") {
            readied(r);
            ensure(
              r.region === s.region,
              "Attachment must be in the same region.",
              409,
            );
            ensure(
              v.share || Object.keys(r.clients).every((id) => id === s.id),
              "Confirm sharing with other consumers.",
              409,
            );
          } else ensure(r.clients[s.id], "This resource is not attached.", 409);
          r.incarnation ??= randomUUID();
          local.plan = {
            ...v,
            incarnation: r.incarnation,
            version: r.version ?? 1,
          };
          return result(
            "Configuration staged",
            "Apply the binding and verify the connection before switching the application.",
            {
              status: "pending",
              facts: {
                Target: r.name,
                Identity: "runtime-" + s.id,
                Access: v.access,
              },
            },
          );
        },
        {
          preview: (v) => {
            const r = selected(list, v.resource);
            return {
              target: r.name,
              changes: {
                Identity: "runtime-" + s.id,
                Region: r.region,
                Consumers:
                  permitted(ctx, r)
                    .map((x) => x.environment)
                    .join(", ") || "None",
                Previous:
                  list.find((x) => x.kind === r.kind && x.clients[s.id])
                    ?.name || "None",
              },
            };
          },
        },
      ),
      action(
        "dependency-apply",
        "Deploy binding",
        "Send a synthetic probe with the staged identity. Keep the old connection on failure.",
        [select("probe", "Connection check", ["Healthy", "Failed"])],
        (v) => {
          const plan = local.plan;
          ensure(plan, "Stage a dependency first.", 409);
          const r = list.find((resource) => resource.name === plan.resource);
          ensure(
            plan.incarnation && r?.incarnation === plan.incarnation,
            "The staged resource is no longer available. Stage the binding again from inventory.",
            409,
          );
          ensure(
            s.status !== "Stopped",
            "Resume this workload before deploying.",
            409,
          );
          if (plan.mode === "Attach") {
            readied(r);
            ensure(
              r.region === s.region,
              "Attachment must be in the same region.",
              409,
            );
            ensure(
              (r.version ?? 1) === plan.version,
              "A credential changed. Restage this connection.",
              409,
            );
            ensure(
              plan.share || Object.keys(r.clients).every((id) => id === s.id),
              "Resource sharing changed. Review the plan again.",
              409,
            );
            if (v.probe === "Failed")
              return result(
                "Connection failed",
                "Previous binding preserved. Retry when the probe passes.",
                { status: "failed" },
              );
            for (const x of list.filter((x) => x.kind === r.kind))
              delete x.clients[s.id];
            r.clients[s.id] = {
              access: plan.access,
              identity: "runtime-" + s.id,
              version: plan.version,
              app: plan.app ?? "main",
            };
          } else {
            ensure(
              r.clients[s.id],
              "This resource is no longer attached.",
              409,
            );
            delete r.clients[s.id];
          }
          delete local.plan;
          return result(
            "Binding verified",
            "The resulting workload identity was read back.",
            {
              facts: {
                Active:
                  list.find((x) => x.kind === r.kind && x.clients[s.id])
                    ?.name ?? "None",
                Identity: "runtime-" + s.id,
                Probe: plan.mode === "Detach" ? "Access removed" : "Connected",
              },
            },
          );
        },
        {
          disabled: local.plan ? undefined : "Stage an attachment first.",
          preview: () => ({
            target: local.plan?.resource,
            changes: {
              Change: local.plan?.mode,
              Permission: local.plan?.access,
            },
          }),
        },
      ),
    ],
  };
}
export function views(ctx) {
  const d = (ctx.org.data ??= initialize(ctx));
  const local = (ctx.state.data ??= {
    instance: "mysql-main",
    bucket: "signing-files",
  });
  const db = d.databases.find((entry) => entry.name === local.instance);
  const unavailable = {
    id: "databases",
    group: "Data",
    title: "Databases",
    description:
      "This instance is no longer available. Select a specific instance under Shared resources.",
    notice: "No replacement has been selected.",
    actions: [],
    sections: [],
    links: [go("Inventory", "resources")],
  };
  const sql = db ? databaseViews(ctx, d, local, db) : [unavailable];
  sql[0].actions.unshift(
    action(
      "db-open",
      "Inspect database",
      "Select an exact project database for the following operations.",
      [select("instance", "Database instance", options(d.databases), db?.name)],
      (v) => {
        local.instance = selected(d.databases, v.instance).name;
        return result(
          "Database selected",
          local.instance + " · " + ctx.scope.project,
          { links: [go("Database details", "databases")] },
        );
      },
      { roles: readers },
    ),
  );
  return [
    resources(ctx, d, local),
    ...sql,
    ...(db ? [recovery(ctx, d, local, db)] : []),
    ...buckets(ctx, d, local),
    ...connections(ctx, d),
  ];
}
