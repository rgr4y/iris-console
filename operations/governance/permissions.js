import { ensure, option } from "../../server/lab/kit.js";
// Training grants only. Never receive or alter the IAM principal behind a signed-in session.
export const abilities = {
  health: "Inspect health",
  logs: "Inspect request and runtime logs",
  release: "Inspect release history",
  rollback: "Route to an existing revision",
  queues: "Inspect queue jobs",
  retry: "Retry a failed job",
  compute: "Inspect web capacity",
  scale: "Stage web capacity",
};
export const allRights = Object.keys(abilities);
const read = ["health", "logs", "release", "queues", "compute"];
export const ceilings = { "Read only": read, Operations: allRights };
export function rights(g, m) {
  const profile = g.roles.find((r) => r.name === m.role);
  ensure(
    profile && Object.hasOwn(ceilings, m.ceiling),
    "This membership needs a valid role and IAM simulation.",
    403,
  );
  const granted = new Set([...profile.rights, ...m.allow]);
  const allowed = ceilings[m.ceiling].filter(
    (k) => granted.has(k) && !m.deny.includes(k),
  );
  const needs = { retry: "queues", rollback: "release", scale: "compute" };
  return allowed.filter((k) => !needs[k] || allowed.includes(needs[k]));
}
export function resolveMember(db, id) {
  ensure(
    typeof id === "string" && id.startsWith("member-"),
    "Choose a valid simulation identity.",
    403,
  );
  for (const [project, org] of Object.entries(db.orgs)) {
    const g = org.governance,
      m = g?.members.find((x) => x.id === id && x.status === "Active");
    if (!m) continue;
    ensure(
      m.reach === "Application" ||
        db.scopes.some(
          (s) =>
            s.project === project && s.id === m.scope && s.appId === m.appId,
        ),
      "The original environment grant has expired.",
      403,
    );
    const scopeIds = db.scopes
      .filter(
        (s) =>
          s.project === project &&
          (m.reach === "Application"
            ? s.appId === m.appId
            : s.id === m.scope ||
              (m.previews &&
                s.appId === m.appId &&
                db.states[s.id]?.workspace?.from === m.scope &&
                s.environment.startsWith("preview-"))),
      )
      .map((x) => x.id);
    ensure(scopeIds.length, "No active assignments remain.", 403);
    return {
      id,
      project,
      scopeIds,
      rights: rights(g, m),
      previews: m.reach === "Application" || m.previews,
    };
  }
  ensure(false, "This membership is no longer active.", 403);
}
export function memberOptions(db, selected) {
  if (selected !== "admin" && !selected?.startsWith("member-")) return [];
  const result = [];
  for (const [project, org] of Object.entries(db.orgs)) {
    for (const member of org.governance?.members || []) {
      if (
        member.status !== "Active" ||
        (selected !== "admin" && member.id !== selected)
      )
        continue;
      if (
        !db.scopes.some(
          (s) =>
            s.project === project &&
            (member.reach === "Application"
              ? s.appId === member.appId
              : s.id === member.scope),
        )
      )
        continue;
      result.push(
        option(member.id, member.email + " · " + project + " · " + member.role),
      );
    }
  }
  return result;
}
// Neither a generic "read" flag nor the enclosing role authorizes new routes.
// A new capability requires an explicit safe view and action mapping.
const viewRules = {
  applications: [],
  health: ["health"],
  requests: ["logs"],
  logs: ["logs"],
  deployments: ["release"],
  "runtime-web": ["compute"],
  "runtime-queues": ["queues"],
};
const actionRules = {
  "inspect-health-window": ["health"],
  "filter-requests": ["logs"],
  "query-logs": ["logs"],
  "inspect-log-stream": ["logs"],
  "inspect-release": ["release"],
  "inspect-commit": ["release"],
  "compare-rollback": ["release"],
  "rollback-traffic": ["release", "rollback"],
  "runtime-web-health": ["compute"],
  "runtime-web-capacity": ["compute", "scale"],
  "runtime-queue-job-inspect": ["queues"],
  "runtime-queue-job-retry": ["queues", "retry"],
  "runtime-queue-job-reconcile": ["queues", "retry"],
};
export function canSee(member, view) {
  return (
    !member ||
    (Object.hasOwn(viewRules, view.id) &&
      viewRules[view.id].every((k) => member.rights.includes(k)))
  );
}
export function canRun(member, op) {
  return (
    !member ||
    (Object.hasOwn(actionRules, op.id) &&
      actionRules[op.id].every((k) => member.rights.includes(k)))
  );
}
export function memberView(member, view) {
  if (!member) return view;
  // Organization-wide promotion, destinations, Git and integration settings are admin context.
  if (view.id === "deployments") {
    const sections = view.sections.filter(
      (s) =>
        s.title === "Active and history" ||
        (member.previews && s.title === "Preview environments"),
    );
    return { ...view, sections, facts: { Access: "Scoped release history" } };
  }
  if (view.id === "applications")
    return {
      ...view,
      sections: view.sections
        .filter((x) => x.title === "Environments")
        .map((s) => ({
          ...s,
          rows: s.rows.map((r) => ({
            ...r,
            details: {
              ...r.details,
              previews: member.previews ? r.details.previews : 0,
            },
          })),
        })),
      facts: {
        Access:
          member.rights.map((k) => abilities[k]).join(", ") ||
          "Application overview only",
        "Preview inheritance": member.previews ? "Included" : "Excluded",
      },
    };
  return view;
}
