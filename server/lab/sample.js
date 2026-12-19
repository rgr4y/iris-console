import { ensure } from "./kit.js";
import { retireBindings } from "./retirement.js";
import { resolveMember } from "../../operations/governance/permissions.js";
export const roleOptions = [
  { value: "viewer", label: "Viewer" },
  { value: "operator", label: "Operator" },
  { value: "admin", label: "Admin" },
  { value: "finance", label: "Finance" },
];
export function environment(
  id,
  organization,
  project,
  environment,
  app = "NotaryDash",
  service = "notarydash-web",
) {
  const prod = environment === "Production";
  return {
    id,
    organization,
    project,
    region: "us-west1",
    app,
    appId: id === "nd-prod" ? "nd-dev" : id,
    environment,
    resource: "projects/" + project + "/locations/us-west1/services/" + service,
    revision: service + (prod ? "-00040-kvm" : "-00042-rjm"),
    deployed: new Date(Date.now() - (prod ? 158400000 : 2880000)).toISOString(),
    requests: prod ? 194706 : 7350,
    errors: prod ? 0.15 : 0.62,
    previews: 0,
    status: "Running",
  };
}
export function world() {
  return {
    version: 1,
    scopes: [
      environment("nd-dev", "NotaryDash", "notarydash", "Development"),
      environment(
        "nd-prod",
        "NotaryDash",
        "notarydash",
        "Production",
        "NotaryDash",
        "notarydash-web-prod",
      ),
      environment("ac-dev", "Acme", "acme-labs", "Development", "Acme Portal"),
    ],
    states: {},
    orgs: {},
    events: [],
    accounts: {},
    organizations: ["NotaryDash", "Acme"],
    pendingOrganizations: [],
  };
}
export function authorized(db, role) {
  if (typeof role === "string" && role.startsWith("member-")) {
    const member = resolveMember(db, role);
    return db.scopes.filter(
      (s) => member.project === s.project && member.scopeIds.includes(s.id),
    );
  }
  ensure(
    roleOptions.some((x) => x.value === role),
    "Choose an available role.",
    403,
  );
  return db.scopes.filter(
    (s) =>
      role === "admin" ||
      (s.project === "notarydash" && (role !== "viewer" || s.id === "nd-dev")),
  );
}
export function context(db, actor, id) {
  const allowed = authorized(db, actor);
  const member = actor.startsWith("member-") ? resolveMember(db, actor) : null;
  const role = member ? "operator" : actor;
  const scope = allowed.find((s) => s.id === id);
  ensure(scope, "This environment is outside your sandbox access.", 403);
  const state = (db.states[id] ??= {
    pending: [],
    applied: [],
    traffic: { [scope.revision]: 100 },
    latestBuilt: scope.revision,
    latestReady: scope.revision,
  });
  const org = (db.orgs[scope.project] ??= {});
  const scopes = allowed.filter((s) => s.project === scope.project);
  function createStage(info, extra) {
    ensure(
      !member &&
        ["admin", "operator"].includes(role) &&
        info.project === scope.project &&
        info.organization === scope.organization,
      "Cannot create this environment.",
      403,
    );
    ensure(
      !db.scopes.some((s) => s.id === info.id) &&
        !Object.hasOwn(db.states, info.id),
      "That environment already exists.",
      409,
    );
    ensure(db.scopes.length < 40, "Remove an unused environment first.", 409);
    if (info.app === scope.app) info.appId = scope.appId;
    db.scopes.push(info);
    scopes.push(info);
    Object.assign(context(db, role, info.id).state, structuredClone(extra));
  }
  function removeStage(target) {
    ensure(
      role === "admin" &&
        target !== id &&
        scopes.some((s) => s.id === target) &&
        db.states[target]?.workspace?.disposable,
      "Only unused sandbox environments can be removed.",
      403,
    );
    db.scopes.splice(
      db.scopes.findIndex((s) => s.id === target),
      1,
    );
    scopes.splice(
      scopes.findIndex((s) => s.id === target),
      1,
    );
    delete db.states[target];
    retireBindings(db, scope.project, target);
  }
  return {
    scope,
    role,
    actor,
    member,
    account: (db.accounts[actor] ??= {}),
    // Cross-environment governance can touch only authorized stages, and only as the administrator.
    settingsFor(target) {
      ensure(
        role === "admin" && scopes.some((x) => x.id === target),
        "Cannot target this environment.",
        403,
      );
      const { pending, applied } = context(db, actor, target).state;
      return { pending, applied };
    },
    state,
    org,
    scopes,
    createStage,
    removeStage,
    organizations: role === "admin" ? db.organizations : [],
    pendingOrganizations: role === "admin" ? db.pendingOrganizations : [],
    events: db.events.filter(
      (e) => e.scope === id && (role === "admin" || e.role === actor),
    ),
  };
}
export const sample = (role = "admin", id = "nd-dev") =>
  context(world(), role, id);
