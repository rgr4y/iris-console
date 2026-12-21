const active = ["PENDING", "QUEUED", "WORKING"];
const statuses = new Set([
  ...active,
  "STATUS_UNKNOWN",
  "SUCCESS",
  "FAILURE",
  "INTERNAL_ERROR",
  "TIMEOUT",
  "CANCELLED",
  "EXPIRED",
]);
const digest = /^sha256:[a-f0-9]{64}$/;
const ref = /^[\w.-][\w./-]{0,255}$/;
const image = /^[\w.-][\w./:-]{0,511}(?:@sha256:[a-f0-9]{64})?$/;

function safe(value, pattern = ref) {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}
function time(value) {
  return safe(value, /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/) &&
    Number.isFinite(Date.parse(value))
    ? value
    : undefined;
}

async function list(parent, key, request, filter) {
  const builds = key === "builds";
  const url = new URL(
    (builds
      ? "https://cloudbuild.googleapis.com/v1/"
      : "https://run.googleapis.com/v2/") +
      parent +
      "/" +
      key,
  );
  if (builds) url.searchParams.set("projectId", parent.split("/")[1]);
  if (filter) url.searchParams.set("filter", filter);
  const recent = builds && !filter;
  if (recent) url.searchParams.set("pageSize", "10");
  const rows = [],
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
    rows.push(...(data[key] ?? []));
    if (recent && rows.length >= 10) return rows.slice(0, 10);
    const next = data.nextPageToken;
    if (!next) return rows;
    if (typeof next !== "string" || seen.has(next) || seen.size >= 100)
      throw Error("Incomplete pagination");
    seen.add(next);
    url.searchParams.set("pageToken", next);
  }
}

function resourceId(name, prefix) {
  if (
    typeof name !== "string" ||
    !name.startsWith(prefix) ||
    !safe(name.slice(prefix.length), /^[a-z0-9-]+$/)
  )
    throw Error("Unexpected resource");
  return name.slice(prefix.length);
}

async function targetImages(parent, key, request) {
  const rows = await list(parent, key, request);
  return rows.flatMap((row) => {
    const id = resourceId(row.name, parent + "/" + key + "/");
    return (row.template?.containers ?? []).flatMap(({ image: label }) => {
      const hash = safe(label, image)?.split("@")[1];
      return hash
        ? [
            {
              hash,
              target: (key === "services" ? "Service " : "Worker pool ") + id,
            },
          ]
        : [];
    });
  });
}

function summarize(row, parent, project, projectNumber, targets) {
  const numeric =
    /^[1-9][0-9]{0,19}$/.test(projectNumber ?? "") &&
    row.projectId === project &&
    typeof row.id === "string" &&
    !row.name?.startsWith(parent + "/");
  const path = numeric
    ? parent.replace(
        "projects/" + project + "/",
        "projects/" + projectNumber + "/",
      )
    : parent;
  const id = resourceId(row.name, path + "/builds/");
  if (
    (row.projectId !== undefined && row.projectId !== project) ||
    (row.id !== undefined && row.id !== id) ||
    !statuses.has(row.status)
  )
    throw Error("Unexpected build");
  const sub = row.substitutions ?? {},
    source = row.source?.repoSource,
    resolved = row.sourceProvenance?.resolvedRepoSource;
  const hashes = new Set(),
    images = new Set();
  for (const result of row.results?.images ?? []) {
    const name = safe(result.name, image);
    if (!name) continue;
    const [tag, pinned] = name.split("@");
    const hash = safe(result.digest ?? pinned, digest);
    if (hash && (!pinned || pinned === hash)) {
      hashes.add(hash);
      images.add(tag + "@" + hash);
    } else images.add(tag);
  }
  if (!images.size)
    for (const label of row.images ?? [])
      if (safe(label, image)) images.add(label);
  return {
    id,
    status: row.status,
    triggerId: safe(row.buildTriggerId),
    repo: safe(
      sub.REPO_FULL_NAME ??
        sub.REPO_NAME ??
        resolved?.repoName ??
        source?.repoName,
    ),
    branch: safe(sub.BRANCH_NAME ?? source?.branchName),
    commit: safe(
      resolved?.commitSha ??
        sub.COMMIT_SHA ??
        sub.REVISION_ID ??
        source?.commitSha,
      /^[a-fA-F0-9]{7,64}$/,
    ),
    created: time(row.createTime),
    started: time(row.startTime),
    finished: time(row.finishTime),
    steps: (row.steps ?? []).map((step, index) => ({
      name: safe(step.id) ?? safe(step.name, image) ?? "Step " + (index + 1),
      status: statuses.has(step.status) ? step.status : "STATUS_UNKNOWN",
    })),
    images: [...images],
    targets: [
      ...new Set(
        targets.filter((t) => hashes.has(t.hash)).map((t) => t.target),
      ),
    ].sort(),
  };
}

export async function buildFeed({ project, projectNumber, region, request }) {
  if (
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? "") ||
    (region !== "global" && !/^[a-z]+-[a-z]+[0-9]+$/.test(region ?? ""))
  )
    throw Error("Invalid scope");
  const parent = "projects/" + project + "/locations/" + region;
  const filter = active.map((status) => 'status="' + status + '"').join(" OR ");
  const [running, recent, groups] = await Promise.all([
    list(parent, "builds", request, filter),
    list(parent, "builds", request),
    region === "global"
      ? []
      : Promise.allSettled(
          ["services", "workerPools"].map((key) =>
            targetImages(parent, key, request),
          ),
        ),
  ]);
  const targets = groups.flatMap((group) =>
    group.status === "fulfilled" ? group.value : [],
  );
  const unique = new Map();
  for (const row of [...recent, ...running]) {
    const build = summarize(row, parent, project, projectNumber, targets);
    unique.set(build.id, build);
  }
  const builds = [...unique.values()].sort(
    (a, b) =>
      Number(active.includes(b.status)) - Number(active.includes(a.status)) ||
      (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0) ||
      a.id.localeCompare(b.id),
  );
  return region === "global" ||
    groups.some((group) => group.status === "rejected")
    ? { builds, targetsUnavailable: true }
    : { builds };
}
