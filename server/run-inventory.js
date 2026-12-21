import {
  GoogleAuth,
  Impersonated,
  Compute,
  JWT,
  BaseExternalAccountClient,
} from "google-auth-library";
import { check } from "./policy.js";
import { snapshots } from "./cache.js";

const scope = "https://www.googleapis.com/auth/cloud-platform";
export async function readerToken(reader) {
  const auth = new GoogleAuth({ scopes: [scope] });
  const source = await auth.getClient();
  const identity =
    source instanceof Compute
      ? (await auth.getCredentials()).client_email
      : source instanceof Impersonated
        ? source.targetPrincipal
        : source instanceof BaseExternalAccountClient
          ? source.getServiceAccountEmail()
          : source instanceof JWT
            ? source.email
            : undefined;
  const client =
    identity === reader
      ? source
      : new Impersonated({
          sourceClient: source,
          targetPrincipal: reader,
          targetScopes: [scope],
          lifetime: 600,
        });
  const { token } = await client.getAccessToken();
  if (!token) throw Error("Missing reader token");
  return token;
}

async function pages(url, key, request, limit = Infinity) {
  const items = [],
    seen = new Set();
  for (;;) {
    const data = await request(url.href);
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      data.error ||
      data.unreachable?.length ||
      data.executionErrors?.length ||
      !Array.isArray(data[key] ?? [])
    )
      throw Error("Incomplete response");
    items.push(...(data[key] ?? []));
    if (items.length >= limit) return items.slice(0, limit);
    const next = data.nextPageToken;
    if (!next) return items;
    if (seen.has(next) || seen.size >= 100)
      throw Error("Pagination incomplete");
    seen.add(next);
    url.searchParams.set("pageToken", next);
  }
}

function scopedName(row, prefix) {
  if (
    typeof row.name !== "string" ||
    !row.name.startsWith(prefix) ||
    !/^[a-z0-9-]+$/.test(row.name.slice(prefix.length))
  )
    throw Error("Unexpected resource");
  return row.name.slice(prefix.length);
}

function fields(values) {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([, v]) => typeof v === "string" || Number.isFinite(v),
    ),
  );
}

function runItem(row, prefix) {
  const name = scopedName(row, prefix);
  const revision = row.latestReadyRevision?.split("/").at(-1);
  const containers = row.template?.containers ?? [];
  const secrets = new Set();
  const details = fields({
    "Configured instances": row.scaling?.manualInstanceCount,
    "Scaling mode": row.scaling?.scalingMode,
    "Min instances": row.scaling?.minInstanceCount,
    "Max instances": row.scaling?.maxInstanceCount,
    "Revision min": row.template?.scaling?.minInstanceCount,
    "Revision max": row.template?.scaling?.maxInstanceCount,
    Updated: row.updateTime,
  });
  for (const [index, container] of containers.entries()) {
    const suffix = containers.length > 1 ? " " + (index + 1) : "";
    Object.assign(
      details,
      fields({
        ["Image" + suffix]: container.image,
        ["CPU" + suffix]: container.resources?.limits?.cpu,
        ["Memory" + suffix]: container.resources?.limits?.memory,
      }),
    );
    for (const entry of container.env ?? [])
      secrets.add(entry.valueSource?.secretKeyRef?.secret);
  }
  for (const volume of row.template?.volumes ?? [])
    secrets.add(volume.secret?.secret);
  const names = [...secrets]
    .filter((x) => typeof x === "string")
    .map((x) => x.split("/").at(-1));
  if (names.length) details.Secrets = names.join(", ");
  const traffic = (row.trafficStatuses ?? row.traffic ?? []).map((t) =>
    fields({ revision: t.revision, type: t.type, percent: t.percent }),
  );
  if (traffic.length)
    details.Traffic = traffic
      .map(
        (t) =>
          (t.revision?.split("/").at(-1) ?? t.type ?? "Unknown") +
          " " +
          (t.percent ?? 0) +
          "%",
      )
      .join(", ");
  const status = row.reconciling
    ? "Updating"
    : ({
        CONDITION_SUCCEEDED: "Ready",
        CONDITION_FAILED: "Failed",
        CONDITION_PENDING: "Pending",
        CONDITION_RECONCILING: "Updating",
      }[row.terminalCondition?.state] ?? "Unknown");
  return {
    name,
    revision,
    status,
    details,
    json: { name: row.name, revision, status, ...details, traffic },
  };
}

async function extraInventory(parent, request, worker, projectNumber) {
  const key = worker ? "workerPools" : "builds";
  const path = parent + "/" + key;
  const url = new URL(
    (worker
      ? "https://run.googleapis.com/v2/"
      : "https://cloudbuild.googleapis.com/v1/") + path,
  );
  if (!worker) url.searchParams.set("projectId", parent.split("/")[1]);
  if (!worker) url.searchParams.set("pageSize", "10");
  try {
    const rows = await pages(url, key, request, worker ? Infinity : 10);
    if (worker) return { workers: rows.map((row) => runItem(row, path + "/")) };
    return {
      builds: rows.map((row) => {
        // Cloud Build may canonicalize only the resource path to a project number.
        const project = parent.split("/")[1];
        const numeric =
          /^[1-9][0-9]{0,19}$/.test(projectNumber ?? "") &&
          row.projectId === project &&
          typeof row.id === "string" &&
          row.id.length > 0;
        const prefix =
          numeric && !row.name?.startsWith(path + "/")
            ? path.replace(
                "projects/" + project + "/",
                "projects/" + projectNumber + "/",
              )
            : path;
        const name = scopedName(row, prefix + "/");
        if (
          (row.projectId !== undefined && row.projectId !== project) ||
          (row.id !== undefined && row.id !== name) ||
          typeof row.status !== "string"
        )
          throw Error("Unexpected build");
        const details = fields({
          Created: row.createTime,
          Started: row.startTime,
          Finished: row.finishTime,
          Duration: row.duration,
          Trigger: row.buildTriggerId,
          Steps: row.steps?.length,
        });
        return {
          name,
          status: row.status,
          details,
          json: { name: row.name, status: row.status, ...details },
        };
      }),
    };
  } catch (error) {
    const kind = worker ? "Worker pool" : "Cloud Build";
    return {
      [worker ? "workerError" : "buildError"]:
        kind +
        (error.status === 403
          ? " access denied. Check reader permissions and API enablement."
          : " inventory unavailable. Retry refresh."),
    };
  }
}

export async function readRegion(project, region, request, now = Date.now()) {
  const parent = "projects/" + project + "/locations/" + region;
  const prefix = parent + "/services/";
  const rows = await pages(
    new URL("https://run.googleapis.com/v2/" + parent + "/services"),
    "services",
    request,
  );
  const services = rows.map((row) => ({
    ...runItem(row, prefix),
    instances: null,
    sampledAt: null,
  }));
  if (!services.length) return { region, services };
  const url = new URL(
    "https://monitoring.googleapis.com/v3/projects/" + project + "/timeSeries",
  );
  url.search = new URLSearchParams({
    filter:
      'metric.type="run.googleapis.com/container/instance_count" AND resource.type="cloud_run_revision" AND resource.labels.project_id="' +
      project +
      '" AND resource.labels.location="' +
      region +
      '"',
    "interval.startTime": new Date(now - 600000).toISOString(),
    "interval.endTime": new Date(now).toISOString(),
    "aggregation.alignmentPeriod": "60s",
    "aggregation.perSeriesAligner": "ALIGN_NEXT_OLDER",
    "aggregation.crossSeriesReducer": "REDUCE_SUM",
    "aggregation.groupByFields": "resource.labels.service_name",
  }).toString();
  try {
    const series = await pages(url, "timeSeries", request);
    const counts = new Map();
    for (const row of series) {
      const name = row.resource.labels.service_name;
      const point = row.points?.[0];
      if (!point) continue;
      const count = point.value.int64Value,
        time = point.interval.endTime;
      if (
        !name ||
        counts.has(name) ||
        !/^\d+$/.test(count) ||
        !Number.isSafeInteger(Number(count)) ||
        !Number.isFinite(Date.parse(time))
      )
        throw Error("Invalid metric");
      counts.set(name, { instances: Number(count), sampledAt: time });
    }
    for (const service of services)
      Object.assign(service, counts.get(service.name));
    return { region, services };
  } catch {
    return { region, services, metricsUnavailable: true };
  }
}

export async function runInventory(
  email,
  env = process.env,
  tokenFor = readerToken,
  send = fetch,
  { cached = false, cache = snapshots } = {},
) {
  const reader = env.IRIS_RUN_READER;
  if (!reader) return { configured: false };
  check(
    email &&
      env.IRIS_RUN_VIEWERS?.split(",")
        .map((x) => x.trim().toLowerCase())
        .includes(email.toLowerCase()),
    403,
    "Cloud Run access is not assigned to this account.",
  );
  const project = env.IRIS_RUN_PROJECT;
  const regions = [
    ...new Set((env.IRIS_RUN_REGIONS || "").split(",").map((x) => x.trim())),
  ];
  check(
    /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project || "") &&
      /^[a-z][a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(reader) &&
      regions.length <= 12 &&
      regions.every((x) => /^[a-z]+-[a-z]+[0-9]+$/.test(x)),
    503,
    "Check the Cloud Run reader configuration.",
  );
  // The same checks as a live read come first; null means nothing stored yet.
  if (cached) return await cache.read("cloud-run", email);
  const token = await tokenFor(reader).catch(() => null);
  check(
    token,
    503,
    "Cloud Run reader credentials unavailable. Check service account impersonation.",
  );
  const signal = AbortSignal.timeout(20000);
  async function request(url) {
    const response = await send(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal,
    });
    if (!response.ok)
      throw Object.assign(Error("Provider error"), { status: response.status });
    return response.json();
  }
  const results = await Promise.all(
    regions.map(async (region) => {
      const parent = "projects/" + project + "/locations/" + region;
      const [services, workers, builds] = await Promise.all([
        readRegion(project, region, request).catch((error) => {
          return {
            region,
            error:
              error.status === 403
                ? "Cloud Run access denied. Check reader permissions and API enablement."
                : "Service inventory unavailable. Retry refresh.",
          };
        }),
        extraInventory(parent, request, true),
        extraInventory(parent, request, false, env.IRIS_RUN_PROJECT_NUMBER),
      ]);
      return { ...services, ...workers, ...builds };
    }),
  );
  return cache.save("cloud-run", email, {
    configured: true,
    project,
    regions: results,
    checkedAt: new Date().toISOString(),
  });
}
