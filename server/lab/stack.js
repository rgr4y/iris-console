import { resources, stackResource } from "../fixtures.js";
import { deployedWeb } from "../../operations/runtime/web.js";
import { capacityWinner } from "../../operations/runtime/time.js";
import { readers } from "./kit.js";

// The pinned topology represents the NotaryDash development fixture only.
// Never display those dependencies for a newly created application or another project.
export function stack(ctx) {
  const { scope, state, org } = ctx;
  if (
    scope.id !== "nd-dev" ||
    scope.project !== "notarydash" ||
    !readers.includes(ctx.role)
  )
    return;
  const stopped = scope.status === "Stopped";
  const output = [];
  const runtime = state.runtime;
  // The schedule holds utilization targets, not CPU or memory allocations.
  function limits(target, baseline) {
    const override = stopped
      ? undefined
      : capacityWinner(runtime.overrides, target, runtime.clock);
    return override
      ? {
          ...baseline,
          min: override.min,
          max: override.max,
          capacityPolicy: override.id,
        }
      : baseline;
  }
  const web = limits("web", deployedWeb(ctx, runtime).capacity);
  const queue = limits(
    "worker/background",
    runtime.workers.find((w) => w.id === "background"),
  );
  for (const original of resources.filter(
    (x) =>
      x.id !== "notarydash-reverb" &&
      ["Worker", "Service", "VM", "Load balancer", "Job"].includes(x.kind),
  )) {
    const x = { ...original };
    const settings =
      x.id === "notarydash-web"
        ? web
        : x.id === "notarydash-queue"
          ? queue
          : undefined;
    if (settings)
      Object.assign(x, {
        cpu: settings.cpu + " vCPU",
        memory: settings.memory + " MiB",
        min: settings.min,
        max: settings.max,
      });
    const summary = stackResource(x);
    if (
      stopped &&
      ["Service", "Worker"].includes(x.kind) &&
      x.id !== "notarydash-cloudflared"
    )
      summary.health = { status: "Idle", unit: "instance", units: 0 };
    const computeId =
      x.id === "notarydash-web"
        ? "web"
        : x.id === "notarydash-queue"
          ? "worker-background"
          : x.id;
    const groupedStop = runtime.compute?.states[computeId] === "Stopped";
    if (groupedStop)
      summary.health = { status: "Idle", unit: "instance", units: 0 };
    const raw = {
      ...x,
      ...(groupedStop ? { status: "Stopped" } : {}),
      ...(settings?.capacityPolicy
        ? { capacityPolicy: settings.capacityPolicy }
        : {}),
      region: scope.region,
      project: scope.project,
      environment: scope.id,
      ...(x.id === "notarydash-web"
        ? {
            revision: scope.revision,
            traffic: stopped || groupedStop ? {} : state.traffic,
          }
        : {}),
    };
    output.push({ ...x, ...summary, raw });
  }
  const data = org.data;
  const attached = (r) => Object.hasOwn(r.clients, scope.id);
  function add(slot, item, provider, attributes, health) {
    if (!item) return;
    const raw = {
      name: item.name,
      region: item.region,
      project: scope.project,
      environment: scope.id,
      status: item.status,
      attributes,
    };
    output.push({
      id: item.name,
      slot,
      kind: item.kind,
      detail: provider + " · " + item.region,
      health: health ?? {
        status: item.status === "Ready" ? "Healthy" : "Unknown",
        units: 1,
        unit: "instance",
      },
      provider,
      attributes,
      raw,
    });
  }
  const db = data.databases.find(attached);
  if (db)
    add("notarydash-prod", db, db.engine, {
      Engine: db.engine,
      Tier: db.tier,
      Storage: db.storage + " GB",
      Access: db.exposure,
      State: db.status,
    });
  const cache = data.cache;
  if (attached(cache))
    add("notarydash-cache", cache, cache.engine, {
      Engine: cache.engine,
      Capacity: cache.size + " GiB",
      Usage: cache.used + " GiB",
      State: cache.status,
    });
  const store = data.buckets.find(attached);
  if (store)
    add(
      "notarydash-storage",
      store,
      "Cloud Storage",
      {
        Name: store.name,
        Access: store.access,
        Retention: store.retention + " days",
      },
      { status: "Healthy", units: 1, unit: "bucket" },
    );
  if (attached(data.sockets)) {
    const ws = data.sockets;
    add(
      "notarydash-reverb",
      ws,
      "Reverb",
      {
        Application: ws.clients[scope.id].app,
        Capacity: String(ws.capacity),
        Distribution: ws.distribution,
      },
      {
        status: stopped ? "Idle" : "Healthy",
        unit: "application",
        units: ws.apps.length,
      },
    );
  }
  return output;
}
