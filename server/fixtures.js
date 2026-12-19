// Static configuration snapshot and synthetic logs. No live cloud connection.
export const resources = [
  {
    id: "notarydash-web",
    kind: "Service",
    detail: "Application · Cloud Run · us-west1",
    min: 2,
    max: 4,
    cpu: "4 vCPU",
    memory: "8 GiB",
  },
  {
    id: "notarydash-reverb",
    kind: "Service",
    detail: "WebSockets · Cloud Run · us-west1",
    min: 1,
    max: 1,
    cpu: "1 vCPU",
    memory: "1 GiB",
  },
  {
    id: "notarydash-www",
    kind: "Service",
    detail: "Public website · Cloud Run · us-west1",
    min: 0,
    max: 4,
    cpu: "1 vCPU",
    memory: "512 MiB",
  },
  {
    id: "notarydash-queue",
    kind: "Worker",
    detail: "Horizon queue · configured instances",
    min: 1,
    max: 1,
    cpu: "2 vCPU",
    memory: "4 GiB",
  },
  {
    id: "notarydash-scheduler",
    kind: "Worker",
    detail: "Scheduler · configured instances",
    min: 1,
    max: 1,
    cpu: "1 vCPU",
    memory: "2 GiB",
  },
  {
    id: "notarydash-cloudflared",
    kind: "Worker",
    detail: "Cloudflare Tunnel · configured instances",
    min: 2,
    max: 2,
    cpu: "1 vCPU",
    memory: "512 MiB",
  },
  {
    id: "notarydash-prod",
    kind: "Database",
    detail: "Cloud SQL · MySQL 8.4 · 500 GB configured",
  },
  {
    id: "notarydash-cache",
    kind: "Cache",
    detail: "Memorystore for Valkey · standard-small · one shard",
  },
  { id: "default", kind: "Network", detail: "VPC network · us-west1" },
  {
    id: "default6",
    kind: "Subnet",
    detail: "Cloud Run direct VPC egress · us-west1",
  },
  {
    id: "notarydash-ilb",
    kind: "Load balancer",
    detail: "Internal application load balancer",
  },
  {
    id: "notarydash-memorystore",
    kind: "Network policy",
    detail: "Memorystore service connection policy",
  },
  {
    id: "ndcr",
    kind: "Registry",
    detail: "Artifact Registry · application images",
  },
  {
    id: "notarydash-app-main",
    kind: "Build",
    detail: "Cloud Build application trigger",
  },
  {
    id: "notarydash-www-main",
    kind: "Build",
    detail: "Cloud Build website trigger",
  },
  {
    id: "notarydash-prod-dotenv",
    kind: "Secret",
    detail: "Secret Manager metadata only",
  },
  {
    id: "notarydash-prod-gemini-api-key",
    kind: "Secret",
    detail: "Secret Manager metadata only",
  },
  {
    id: "notarydash-cloudflared-token",
    kind: "Secret",
    detail: "Secret Manager metadata only",
  },
  {
    id: "notarydash-migrate",
    kind: "Job",
    detail: "Cloud Run database migration job",
  },
  {
    id: "nd-dev-arm64",
    kind: "VM",
    detail: "ARM development worker · us-west1-c",
  },
];
for (const suffix of [
  "app-key",
  "db-password",
  "sendgrid-key",
  "jira-demo-url",
  "jira-demo-secret",
]) {
  resources.push({
    id: "notarydash-www-" + suffix,
    kind: "Secret",
    detail: "Website · metadata only",
  });
}
export const logs = [
  {
    time: "2026-12-17T13:48:11Z",
    service: "notarydash-web",
    severity: "INFO",
    message: "Sample request completed successfully",
  },
  {
    time: "2026-12-17T13:47:39Z",
    service: "notarydash-queue",
    severity: "INFO",
    message: "Sample queued job completed",
  },
  {
    time: "2026-12-17T13:46:10Z",
    service: "notarydash-scheduler",
    severity: "INFO",
    message: "Sample scheduled task started",
  },
  {
    time: "2026-12-17T13:44:42Z",
    service: "notarydash-reverb",
    severity: "WARNING",
    message: "Sample connection retry",
  },
  {
    time: "2026-12-17T13:43:05Z",
    service: "notarydash-cloudflared",
    severity: "INFO",
    message: "Sample tunnel connection established",
  },
];

// Simulation-only counts, separate from deployment limits.
export function stackResource(row) {
  const { id, kind, detail } = row;
  const summary = { id, kind, detail };
  if (["Worker", "Service"].includes(kind)) {
    const units =
      kind === "Worker"
        ? row.min
        : Math.max(row.min, Math.min(row.max, id === "notarydash-web" ? 3 : 1));
    summary.health = {
      units,
      unit: "instance",
      status: units ? "Healthy" : "Idle",
    };
  } else if (
    ["Database", "Cache", "Load balancer", "VM", "Job"].includes(kind)
  ) {
    summary.health = {
      units: 1,
      unit:
        kind === "Job"
          ? "job"
          : kind === "Cache"
            ? "shard"
            : kind === "Load balancer"
              ? "balancer"
              : "instance",
      status: kind === "Job" ? "Idle" : kind === "VM" ? "Unknown" : "Healthy",
    };
  }
  return summary;
}
