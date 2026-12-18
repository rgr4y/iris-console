const root = "/v2/projects/notarydash/locations/us-west1";
const web = root + "/services/notarydash-web";
const short = (name) => name.split("/").at(-1);
async function request(actor, path, method = "GET", body, version) {
  const headers = { "X-Iris-Demo-Actor": actor };
  if (body) headers["Content-Type"] = "application/json";
  if (version) headers["If-Match"] = String(version);
  const response = await fetch(path, {
    headers,
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error.message);
  return data;
}
export async function load(actor) {
  const get = (path) => request(actor, path);
  const state = await get("/api/session");
  const can = (key) => state.permissions.includes(key);
  state.logs = [];
  state.revisions = [];
  state.builds = [];
  const find = (id) => state.resources.find((row) => row.id === id);
  const project = "/v1/projects/notarydash";
  const region = project + "/locations/us-west1";
  const compute = "/compute" + project;
  const endpoints = [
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
        const response = await get(path);
        for (const item of response[key]) {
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
    for (const collection of ["services", "workerPools"]) {
      const records = (await get(root + "/" + collection))[collection];
      for (const record of records) {
        const worker = collection === "workerPools";
        const limits = record.template.containers[0].resources.limits;
        Object.assign(find(short(record.name)), {
          raw: record,
          path: root + "/" + collection,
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
    const { entries } = await request(actor, "/v2/entries:list", "POST", {
      resourceNames: ["projects/notarydash"],
      orderBy: "timestamp desc",
    });
    state.logs = entries.map((entry) => ({
      time: entry.timestamp,
      service:
        entry.resource.labels.service_name ||
        entry.resource.labels.worker_pool_name,
      severity: entry.severity,
      message: entry.textPayload,
    }));
  }
  if (can("releases.read")) {
    const { revisions } = await get(web + "/revisions");
    state.revisions = revisions.map((item) => ({
      id: short(item.name),
      title: item.annotations["iris.example/title"],
      commit: item.labels["commit-sha"],
      time: new Date(item.createTime).toISOString().slice(11, 16) + " UTC",
      serving: short(item.name) === state.serving,
    }));
    state.builds = (
      await get("/v1/projects/notarydash/locations/us-west1/builds")
    ).builds;
  }
  if (can("metrics.read")) {
    state.requests = {};
    for (const hours of [1, 6]) {
      const params = new URLSearchParams({
        filter:
          'metric.type = "run.googleapis.com/request_count" AND resource.labels.service_name = "notarydash-web"',
        "interval.startTime":
          "2026-12-17T" + (hours === 1 ? "13" : "08") + ":00:00Z",
        "interval.endTime": "2026-12-17T14:00:00Z",
      });
      const { timeSeries } = await get(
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
export async function change(state, input) {
  const { action, resource, min, max, sets, grants, denies } = input;
  const send = (path, body, method = "PATCH") =>
    request(state.actor, path, method, body, state.version);
  if (action === "access.update")
    return send("/api/access/" + resource, { sets, grants, denies });
  let operation;
  if (action === "jobs.run")
    operation = await send(root + "/jobs/notarydash-migrate:run", {}, "POST");
  else {
    const rollback = action === "releases.rollback";
    if (!rollback && action !== "compute.scale")
      throw Error("Unknown operation");
    const worker =
      !rollback &&
      state.resources.find((row) => row.id === resource).kind === "Worker";
    const path = rollback
      ? web
      : root + (worker ? "/workerPools/" : "/services/") + resource;
    const mask = rollback
      ? "traffic"
      : worker
        ? "scaling.manualInstanceCount"
        : "template.scaling.minInstanceCount,template.scaling.maxInstanceCount";
    const fields = rollback
      ? {
          traffic: [
            {
              type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
              revision: resource,
              percent: 100,
            },
          ],
        }
      : worker
        ? { scaling: { manualInstanceCount: min } }
        : {
            template: {
              scaling: { minInstanceCount: min, maxInstanceCount: max },
            },
          };
    operation = await send(path + "?updateMask=" + mask, {
      name: path.slice(4),
      etag: String(state.version),
      ...fields,
    });
  }
  const result = await request(state.actor, "/v2/" + operation.name);
  if (!result.done || result.error)
    throw Error(result.error?.message || "Operation pending");
  return result;
}
