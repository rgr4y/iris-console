import { utcTime } from "./time.mjs";
import type { ConsoleState, ConsoleChange, Session } from "~~/shared/console";

type InventoryItem = { name: string };
type RunItem = InventoryItem & {
  template: {
    containers: [{ resources: { limits: { cpu: string; memory: string } } }];
    scaling: { minInstanceCount: number; maxInstanceCount: number };
  };
  scaling: { manualInstanceCount: number };
};
type LogEntry = {
  timestamp: string;
  resource: { labels: { service_name?: string; worker_pool_name?: string } };
  severity: string;
  textPayload: string;
};
type RevisionItem = InventoryItem & {
  annotations: { "iris.example/title": string };
  labels: { "commit-sha": string };
  createTime: string;
};
type Points = { timeSeries: [{ points: { value: { int64Value: string } }[] }] };
type Operation = { name: string; done?: boolean; error?: { message: string } };

export class ConsoleError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
const root = "/v2/projects/notarydash/locations/us-west1";
const web = root + "/services/notarydash-web";
const short = (name: string) => name.slice(name.lastIndexOf("/") + 1);
async function request<T>(
  actor: string,
  path: string,
  method = "GET",
  body?: object,
  version?: number,
  preview = false,
): Promise<T> {
  const headers: Record<string, string> = { "X-Iris-Demo-Actor": actor };
  if (preview) headers["X-Iris-Preview"] = "isolated";
  if (body) headers["Content-Type"] = "application/json";
  if (version) headers["If-Match"] = String(version);
  const response = await fetch(path, {
    headers,
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new ConsoleError(data.error.message, response.status);
  return data;
}
export async function load(
  actor: string,
  preview = false,
): Promise<ConsoleState> {
  const get = <T>(path: string) =>
    request<T>(actor, path, "GET", undefined, undefined, preview);
  const session = await get<Session>("/api/session");
  if (
    session.actor !== actor ||
    (preview &&
      (!(session as Session & { preview?: boolean }).preview ||
        !session.expires ||
        session.iamMode !== "fixture")) ||
    Boolean(session.google) !== (actor === "google")
  )
    throw new ConsoleError("Unexpected identity. Sign out and retry.", 403);
  const state: ConsoleState = {
    ...session,
    logs: [],
    revisions: [],
    builds: [],
    requests: {},
  };
  const can = (key: string) => state.permissions.includes(key);
  const find = (id: string) => state.resources.find((row) => row.id === id);
  const project = "/v1/projects/notarydash";
  const region = project + "/locations/us-west1";
  const compute = "/compute" + project;
  const endpoints: [string, string, string][] = [
    [project + "/instances", "items", "Database"],
    [region + "/instances", "instances", "Cache"],
    [region + "/repositories", "repositories", "Registry"],
    [region + "/triggers", "triggers", "Build"],
    [compute + "/global/networks", "items", "Network"],
    [compute + "/regions/us-west1/subnetworks", "items", "Subnet"],
    [compute + "/zones/us-west1-c/instances", "items", "VM"],
    [compute + "/regions/us-west1/urlMaps", "items", "Load balancer"],
    [
      region + "/serviceConnectionPolicies",
      "serviceConnectionPolicies",
      "Network policy",
    ],
    [root + "/jobs", "jobs", "Job"],
    [project + "/secrets", "secrets", "Secret"],
  ];
  await Promise.all(
    endpoints
      .filter(([, , kind]) =>
        can(kind === "Secret" ? "secrets.list" : "inventory.read"),
      )
      .map(async ([path, key, kind]) => {
        const response = await get<Record<string, InventoryItem[]>>(path);
        const items = response[key];
        if (!items) throw Error("Missing inventory response for " + kind);
        for (const item of items) {
          const row = state.resources.find(
            (itemRow) =>
              itemRow.kind === kind && itemRow.id === short(item.name),
          );
          if (row) {
            row.raw = item;
            row.path = path;
          }
        }
      }),
  );
  if (can("compute.read")) {
    for (const collection of state.google
      ? ["services"]
      : ["services", "workerPools"]) {
      const records = state.google
        ? [await get<RunItem>(web)]
        : (await get<Record<string, RunItem[]>>(root + "/" + collection))[
            collection
          ];
      if (!records) throw Error("Missing Cloud Run response for " + collection);
      for (const record of records) {
        const worker = collection === "workerPools";
        const limits = record.template.containers[0].resources.limits;
        const resource = find(short(record.name));
        if (!resource || (state.google && record.name !== web.slice(4)))
          throw new ConsoleError("Resource is outside this session.", 403);
        Object.assign(resource, {
          raw: record,
          path: state.google ? web : root + "/" + collection,
          cpu: limits.cpu + " vCPU",
          memory: limits.memory + "B",
          min: worker
            ? record.scaling.manualInstanceCount
            : record.template.scaling.minInstanceCount,
          max: worker
            ? record.scaling.manualInstanceCount
            : record.template.scaling.maxInstanceCount,
        });
      }
    }
  }
  if (can("logs.read")) {
    const { entries } = await request<{ entries: LogEntry[] }>(
      actor,
      "/v2/entries:list",
      "POST",
      {
        resourceNames: ["projects/notarydash"],
        orderBy: "timestamp desc",
      },
      undefined,
      preview,
    );
    state.logs = entries.map((entry) => ({
      time: entry.timestamp,
      service:
        entry.resource.labels.service_name ||
        entry.resource.labels.worker_pool_name ||
        "Unknown service",
      severity: entry.severity,
      message: entry.textPayload,
    }));
  }
  if (can("releases.read")) {
    const { revisions } = await get<{ revisions: RevisionItem[] }>(
      web + "/revisions",
    );
    state.revisions = revisions.map((item) => ({
      id: short(item.name),
      title: item.annotations["iris.example/title"],
      commit: item.labels["commit-sha"],
      time: utcTime(item.createTime),
      serving: short(item.name) === state.serving,
    }));
    if (!state.google)
      state.builds = (
        await get<{ builds: ConsoleState["builds"] }>(
          "/v1/projects/notarydash/locations/us-west1/builds",
        )
      ).builds;
  }
  if (can("metrics.read")) {
    for (const hours of [1, 6]) {
      const params = new URLSearchParams({
        filter:
          'metric.type = "run.googleapis.com/request_count" AND resource.labels.service_name = "notarydash-web"',
        "interval.startTime":
          "2026-12-17T" + (hours === 1 ? "13" : "08") + ":00:00Z",
        "interval.endTime": "2026-12-17T14:00:00Z",
      });
      const { timeSeries } = await get<Points>(
        "/v3/projects/notarydash/timeSeries?" + params,
      );
      state.requests[hours] = timeSeries[0].points
        .reverse()
        .map((point) =>
          Math.round(Number(point.value.int64Value) / (hours * 2)),
        );
    }
  }
  return state;
}
export async function change(
  state: ConsoleState,
  input: ConsoleChange,
  preview = false,
) {
  const { action, resource } = input;
  const send = (path: string, body: object, method = "PATCH") =>
    request<Operation>(state.actor, path, method, body, state.version, preview);
  if (input.action === "access.update") {
    const { sets, grants, denies } = input;
    return request<{ id: string; permissions: string[] }>(
      state.actor,
      "/api/access/" + resource,
      "PATCH",
      { sets, grants, denies },
      state.version,
      preview,
    );
  }
  let operation;
  if (action === "jobs.run") {
    operation = await send(root + "/jobs/notarydash-migrate:run", {}, "POST");
  } else {
    const rollback = action === "releases.rollback";
    if (!rollback && action !== "compute.scale")
      throw Error("Unknown operation");
    const target = state.resources.find((row) => row.id === resource);
    if (!rollback && !target) throw Error("Resource is no longer visible.");
    const worker = !rollback && target?.kind === "Worker";
    const path = rollback
      ? web
      : root + (worker ? "/workerPools/" : "/services/") + resource;
    const mask = rollback
      ? "traffic"
      : worker
        ? "scaling.manualInstanceCount"
        : "template.scaling.minInstanceCount,template.scaling.maxInstanceCount";
    const fields =
      input.action === "compute.scale"
        ? worker
          ? { scaling: { manualInstanceCount: input.min } }
          : {
              template: {
                scaling: {
                  minInstanceCount: input.min,
                  maxInstanceCount: input.max,
                },
              },
            }
        : {
            traffic: [
              {
                type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
                revision: resource,
                percent: 100,
              },
            ],
          };
    operation = await send(path + "?updateMask=" + mask, {
      name: path.slice(4),
      etag: String(state.version),
      ...fields,
    });
  }
  const result = await request<Operation>(
    state.actor,
    "/v2/" + operation.name,
    "GET",
    undefined,
    undefined,
    preview,
  );
  if (!result.done || result.error)
    throw Error(result.error?.message || "Operation pending");
  return result;
}
