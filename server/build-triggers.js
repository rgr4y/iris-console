import { isDeepStrictEqual } from "node:util";
// Keep the complete provider configuration server-side for the review window.
const configurations = new WeakMap();
const api = "https://cloudbuild.googleapis.com/v1/";
const matches = (value, pattern) =>
  typeof value === "string" && pattern.test(value);
const identifier = (value) =>
  matches(value, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
function check(
  condition,
  status = 502,
  message = "Invalid Cloud Build response",
) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export function validBranch(value) {
  return (
    matches(value, /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,254}$/) &&
    !value.includes("..") &&
    !value.endsWith(".") &&
    !value.startsWith("refs/") &&
    value
      .split("/")
      .every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}
function parents({ project, projectNumber, region }) {
  check(
    matches(project, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/) &&
      matches(region, /^(global|[a-z]+-[a-z]+[1-9][0-9]?)$/) &&
      (!projectNumber || matches(projectNumber, /^[1-9][0-9]{0,19}$/)),
    400,
    "Invalid Cloud Build location",
  );
  return [project, projectNumber]
    .filter(Boolean)
    .map((id) => "projects/" + id + "/locations/" + region);
}
function describe(t, scopes) {
  check(identifier(t?.id) && identifier(t.name));
  check(scopes.some((p) => t.resourceName === p + "/triggers/" + t.id));
  const { id, name, disabled = false } = t;
  const { approvalRequired: approval = false } = t.approvalConfig ?? {};
  check(typeof disabled === "boolean" && typeof approval === "boolean");
  const account = t.serviceAccount;
  const scopedAccount =
    matches(
      account,
      /^projects\/[a-z0-9-]+\/serviceAccounts\/[a-z0-9-]+@[a-z0-9-]+(?:\.iam)?\.gserviceaccount\.com$/,
    ) && scopes.some((p) => p.split("/")[1] === account.split("/")[1]);
  const event = t.repositoryEventConfig ?? t.github ?? t.triggerTemplate;
  const pattern = event?.push?.branch ?? event?.branchName;
  const branch =
    typeof pattern === "string" &&
    pattern.startsWith("^") &&
    pattern.endsWith("$")
      ? pattern.slice(1, -1)
      : "";
  const exact = validBranch(branch) && !branch.includes(".");
  const repo = t.github
    ? t.github.owner + "/" + t.github.name
    : (event?.repoName ??
      (typeof event?.repository === "string" &&
        event.repository.split("/").pop()));
  const result = {
    id,
    name,
    disabled,
    approval,
    ...(scopedAccount && { serviceAccount: account }),
    ...(matches(repo, /^[a-zA-Z0-9_.-]{1,128}(\/[a-zA-Z0-9_.-]{1,128})?$/) && {
      repo,
    }),
    ...(exact && { branch }),
    ...(disabled
      ? { reason: "Trigger is disabled" }
      : !exact || event?.push?.invertRegex || event?.invertRegex
        ? { reason: "Unsupported branch trigger" }
        : {}),
  };
  configurations.set(result, structuredClone(t));
  return result;
}
// https://cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.triggers/list
export async function listTriggers(options) {
  const scopes = parents(options);
  const url = new URL(api + scopes[0] + "/triggers");
  url.searchParams.set("projectId", options.project);
  const result = new Map(),
    seen = new Set();
  for (;;) {
    const page = await options.request(url.href);
    check(page && typeof page === "object" && !Array.isArray(page));
    const { triggers = [], nextPageToken = "" } = page;
    check(Array.isArray(triggers) && typeof nextPageToken === "string");
    for (const trigger of triggers) {
      const item = describe(trigger, scopes);
      check(!result.has(item.id));
      result.set(item.id, item);
    }
    if (!nextPageToken) return [...result.values()];
    check(!seen.has(nextPageToken) && seen.size < 99);
    seen.add(nextPageToken);
    url.searchParams.set("pageToken", nextPageToken);
  }
}
// https://cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.triggers/run
export async function runTrigger(options, triggerId, branch, expected) {
  const scopes = parents(options);
  check(
    identifier(triggerId) && validBranch(branch),
    400,
    "Invalid trigger or branch",
  );
  const { project: projectId, request } = options;
  const url = api + scopes[0] + "/triggers/" + triggerId;
  // Repeat the same regional list at confirmation to verify the full configuration
  // using only the permissions required to browse and run triggers.
  const trigger = (await listTriggers(options)).find((t) => t.id === triggerId);
  check(trigger, 409, "Trigger no longer exists");
  if (expected)
    check(
      configurations.has(expected) &&
        isDeepStrictEqual(
          configurations.get(trigger),
          configurations.get(expected),
        ),
      409,
      "Trigger changed after review",
    );
  check(!trigger.reason, 409, trigger.reason);
  check(trigger.branch === branch, 409, "Branch differs from trigger");
  const op = await request(url + ":run", {
    projectId,
    triggerId,
    source: { branchName: branch },
  });
  check(op && !op.error);
  const build = op.metadata?.build ?? op.response;
  const operation = op.name;
  const buildId = build?.id;
  check(operation !== undefined || buildId !== undefined);
  if (operation !== undefined)
    check(
      typeof operation === "string" &&
        scopes.some(
          (p) =>
            (operation === p + "/operations/" + operation.split("/").pop() &&
              identifier(operation.split("/").pop())) ||
            (identifier(buildId) &&
              operation ===
                `operations/build/${p.split("/")[1]}/${Buffer.from(buildId).toString("base64url")}`),
        ),
    );
  if (buildId !== undefined) {
    check(identifier(buildId));
    if (build.name !== undefined)
      check(scopes.some((p) => build.name === p + "/builds/" + buildId));
    if (build.buildTriggerId !== undefined)
      check(build.buildTriggerId === triggerId);
    if (build.projectId !== undefined)
      check(scopes.some((p) => p.split("/")[1] === build.projectId));
  }
  return { ...(buildId && { buildId }), ...(operation && { operation }) };
}
