import { isDeepStrictEqual } from "node:util";
import { inventory } from "./inventory.js";
import { check } from "./policy.js";
import { logs } from "./fixtures.js";
export const parent = "projects/notarydash/locations/us-west1";
export const run = "/v2/" + parent;
export const web = run + "/services/notarydash-web";
export const metrics = "/v3/projects/notarydash/timeSeries";
export const job = run + "/jobs/notarydash-migrate:run";
export const builds = "/v1/" + parent + "/builds";
export const revisionList = [
  "Retry failed webhook deliveries",
  "Index order search",
  "Update worker limits",
  "Cache signing templates",
].map((title, index) => {
  const id =
    "notarydash-web-000" +
    (42 - index) +
    "-" +
    ["abc", "def", "ghi", "jkl"][index];
  return {
    name: web.slice(4) + "/revisions/" + id,
    labels: {
      "commit-sha": ["a91bd43", "97d30ae", "32e80bf", "3c177df"][index],
    },
    annotations: { "iris.example/title": title },
    createTime:
      "2026-12-17T" + ["13:42", "11:16", "09:05", "07:31"][index] + ":00Z",
  };
});
export const short = (name) => name.split("/").at(-1);
export const traffic = (id) => [
  {
    type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
    revision: id,
    percent: 100,
  },
];
const shape = (row, db) => {
  const worker = row.kind === "Worker";
  const name =
    parent + "/" + (worker ? "workerPools" : "services") + "/" + row.id;
  const template = {
    containers: [
      {
        image:
          row.id === "notarydash-cloudflared"
            ? "docker.io/cloudflare/cloudflared:latest"
            : "us-west1-docker.pkg.dev/notarydash/ndcr/" +
              (row.id === "notarydash-www" ? "www" : "app") +
              ":fixture",
        resources: {
          limits: {
            cpu: row.cpu.split(" ")[0],
            memory: row.memory.replace(" ", "").replace(/B$/, ""),
          },
        },
      },
    ],
  };
  if (!worker)
    template.scaling = { minInstanceCount: row.min, maxInstanceCount: row.max };
  return {
    name,
    template,
    etag: String(db.version),
    ...(worker ? { scaling: { manualInstanceCount: row.min } } : {}),
    ...(row.id === "notarydash-web" ? { traffic: traffic(db.serving) } : {}),
  };
};
export function fixture(db, method, url, body, allow) {
  const { pathname: path, searchParams: params } = url;
  const read = method === "GET";
  const rows = db.resources;
  if (read && path === web + "/revisions") {
    allow("releases.read");
    return { revisions: revisionList };
  }
  if (read && path === metrics) {
    allow("metrics.read");
    const filter = params.get("filter") || "";
    const type = filter.match(/metric.type\s*=\s*"([^"]+)"/)?.[1];
    check(
      type === "run.googleapis.com/request_count" &&
        params.has("interval.endTime") &&
        params.has("interval.startTime"),
    );
    const end = Date.parse(params.get("interval.endTime")),
      start = Date.parse(params.get("interval.startTime"));
    check(Number.isFinite(start) && Number.isFinite(end) && end > start);
    const step = (end - start) / 30;
    return {
      timeSeries: [
        {
          metric: { type },
          resource: {
            type: "cloud_run_revision",
            labels: {
              service_name: "notarydash-web",
              location: "us-west1",
              project_id: "notarydash",
            },
          },
          metricKind: "DELTA",
          valueType: "INT64",
          points: Array.from({ length: 30 }, (_, i) => ({
            interval: {
              startTime: new Date(end - (i + 1) * step).toISOString(),
              endTime: new Date(end - i * step).toISOString(),
            },
            value: {
              int64Value: String(
                Math.round(
                  ((1248 - i * 22 + Math.sin(i * 2) * 90) * step) / 60000,
                ),
              ),
            },
          })),
        },
      ],
    };
  }
  if (method === "POST" && path === "/v2/entries:list") {
    allow("logs.read");
    check(
      JSON.stringify(body.resourceNames) === '["projects/notarydash"]',
      403,
      "Project outside scope",
    );
    return {
      entries: logs.map((row) => ({
        timestamp: row.time,
        severity: row.severity,
        textPayload: row.message,
        logName: "projects/notarydash/logs/iris",
        resource: {
          type: row.service.match(/queue|scheduler|cloudflared/)
            ? "cloud_run_worker_pool"
            : "cloud_run_revision",
          labels: {
            [row.service.match(/queue|scheduler|cloudflared/)
              ? "worker_pool_name"
              : "service_name"]: row.service,
            location: "us-west1",
          },
        },
      })),
    };
  }
  if (read && path.startsWith(run + "/operations/")) {
    const op = db.operations.find((entry) => entry.name === path.slice(4));
    check(op, 404, "Operation not found");
    allow(op.permission);
    return op.result;
  }
  if (method === "POST" && path === job) {
    allow("jobs.run");
    check(!Object.keys(body).length, 400, "Overrides are forbidden");
    return complete(db, "jobs.run", "notarydash-migrate", {
      name: parent + "/jobs/notarydash-migrate/executions/mock-" + db.version,
      "@type": "type.googleapis.com/google.cloud.run.v2.Execution",
      succeededCount: 1,
    });
  }
  for (const [kind, collection] of [
    ["Service", "services"],
    ["Worker", "workerPools"],
  ]) {
    const base = run + "/" + collection;
    if (read && path === base) {
      allow("compute.read");
      return {
        [collection]: rows
          .filter((row) => row.kind === kind)
          .map((row) => shape(row, db)),
      };
    }
    const row = rows.find(
      (item) => item.kind === kind && path === base + "/" + item.id,
    );
    if (!row) continue;
    if (read) {
      allow("compute.read");
      return shape(row, db);
    }
    check(method === "PATCH", 405, "Unsupported method");
    const mask = params.get("updateMask");
    const rollback = mask === "traffic";
    const permission = rollback ? "releases.rollback" : "compute.scale";
    allow(permission);
    check(
      body.name === path.slice(4) && body.etag === String(db.version),
      409,
      "Refresh before changing this resource",
    );
    const exact = (expected) =>
      check(
        isDeepStrictEqual(body, {
          name: body.name,
          etag: body.etag,
          ...expected,
        }),
        400,
        "Only approved fields may change",
      );
    if (rollback) {
      const id = body.traffic?.[0]?.revision;
      check(
        path === web &&
          revisionList.some((rev) => short(rev.name) === id) &&
          id !== db.serving,
      );
      exact({ traffic: traffic(id) });
      db.serving = id;
    } else {
      const worker = kind === "Worker";
      check(
        mask ===
          (worker
            ? "scaling.manualInstanceCount"
            : "template.scaling.minInstanceCount,template.scaling.maxInstanceCount"),
      );
      const min = worker
        ? body.scaling?.manualInstanceCount
        : body.template?.scaling?.minInstanceCount;
      const max = worker ? min : body.template?.scaling?.maxInstanceCount;
      check(
        Number.isInteger(min) &&
          Number.isInteger(max) &&
          min >= (worker ? 1 : 0) &&
          max >= Math.max(1, min) &&
          max <= 10,
        400,
        "Expected whole limits from 0 to 10, with at least one maximum instance",
      );
      check(
        !["notarydash-scheduler", "notarydash-reverb"].includes(row.id) ||
          (min === 1 && max === 1),
        400,
        "This workload must stay at one instance",
      );
      exact(
        worker
          ? { scaling: { manualInstanceCount: min } }
          : {
              template: {
                scaling: { minInstanceCount: min, maxInstanceCount: max },
              },
            },
      );
      Object.assign(row, { min, max });
    }
    return complete(db, permission, row.id, {
      "@type":
        "type.googleapis.com/google.cloud.run.v2." +
        (kind === "Worker" ? "WorkerPool" : "Service"),
      ...shape(row, { ...db, version: db.version + 1 }),
    });
  }
  if (read && path === builds) {
    allow("releases.read");
    return {
      builds: revisionList.map((revision, index) => ({
        id: "fixture-build-" + (42 - index),
        status: "SUCCESS",
        createTime: revision.createTime,
        projectId: "notarydash",
      })),
    };
  }
  const data = inventory(rows);
  if (read && Object.hasOwn(data, path)) {
    allow(
      path.endsWith("/secrets")
        ? "secrets.list"
        : path === builds
          ? "releases.read"
          : "inventory.read",
    );
    return data[path];
  }
  check(false, 404, "No fixture for this resource");
}
function complete(db, permission, resource, response) {
  const name = parent + "/operations/mock-" + db.version;
  const result = { name, done: true, response };
  db.operations.unshift({ name, permission, resource, result });
  db.operations.length = Math.min(100, db.operations.length);
  return result;
}
