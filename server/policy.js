export const catalog = {
  "metrics.read": "View web service health",
  "compute.read": "Inspect Cloud Run services and worker pools",
  "compute.scale": "Adjust capacity within approved bounds",
  "logs.read": "Read filtered runtime logs",
  "inventory.read": "Inspect data, networking and registry metadata",
  "secrets.list": "List secret names only",
  "secrets.reveal": "Reveal fixture secret versions",
  "secrets.edit": "Create fixture secret versions",
  "secrets.request": "Request a secret or config change for approval",
  "secrets.approve": "Approve or deny other people's secret change requests",
  "releases.read": "Inspect builds and revisions",
  "releases.rollback": "Route web traffic to an existing revision",
  "jobs.run": "Execute the fixed migration job without overrides",
  "audit.read": "Review operator activity",
  "access.read": "Review the permission matrix",
  "access.update": "Manage other developers within their IAM ceiling",
};
export const sets = {
  Observer: ["metrics.read", "compute.read", "releases.read"],
  Diagnostics: ["logs.read", "inventory.read"],
  Capacity: ["compute.read", "compute.scale"],
  Delivery: ["releases.read", "releases.rollback"],
  Maintenance: ["jobs.run", "audit.read", "secrets.list"],
};
const all = Object.keys(catalog);
const operator = all.filter(
  (key) =>
    !key.startsWith("access.") &&
    !["secrets.reveal", "secrets.edit", "secrets.approve"].includes(key),
);
function person(id, name, base, groups, grants = []) {
  return {
    id,
    name,
    email: id + "@example.invalid",
    base,
    sets: groups,
    grants,
    denies: [],
  };
}
export const people = [
  person(
    "alex",
    "Alex · Developer",
    operator.filter(
      (key) => !["jobs.run", "secrets.list", "audit.read"].includes(key),
    ),
    ["Observer", "Diagnostics"],
  ),
  person(
    "sam",
    "Sam · Operator",
    operator,
    ["Observer", "Diagnostics", "Capacity", "Delivery"],
    ["secrets.request"],
  ),
  person("lee", "Lee · Viewer", sets.Observer, ["Observer"]),
  person("admin", "Rob · Admin", all, Object.keys(sets), [
    "access.read",
    "access.update",
    "secrets.reveal",
    "secrets.edit",
    "secrets.request",
    "secrets.approve",
  ]),
];
export function effective(user) {
  const allowed = new Set([
    ...user.grants,
    ...user.sets.flatMap((group) => sets[group]),
  ]);
  return user.base.filter(
    (key) => allowed.has(key) && !user.denies.includes(key),
  );
}
export function check(ok, code = 400, message = "Invalid request") {
  if (!ok) throw Object.assign(new Error(message), { code });
}
export function edit(actor, user, body) {
  check(
    user && user.id !== actor.id && !user.base.includes("access.update"),
    403,
    "Protected identity",
  );
  const valid = (items, options) =>
    Array.isArray(items) &&
    items.every((item) => typeof item === "string" && options.includes(item)) &&
    new Set(items).size === items.length;
  check(
    Object.keys(body).length === 3 &&
      valid(body.sets, Object.keys(sets)) &&
      valid(body.grants, user.base) &&
      valid(body.denies, all) &&
      !body.grants.some((key) => body.denies.includes(key)),
    400,
    "Invalid set, override or IAM ceiling",
  );
  return { sets: body.sets, grants: body.grants, denies: body.denies };
}
