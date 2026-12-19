import { randomUUID } from "node:crypto";
import {
  action,
  admin,
  ensure,
  go,
  launch,
  option,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";
import { abilities, allRights, ceilings, rights } from "./permissions.js";
export const fixtureEmail = (s) => {
  const e = s.toLowerCase();
  ensure(
    /^[a-z0-9][a-z0-9._+-]{0,48}@[a-z0-9][a-z0-9.-]{0,36}\.(test|invalid)$/.test(
      e,
    ),
    "Use an example address ending in .test or .invalid.",
  );
  return e;
};
export const label = (name) => {
  ensure(
    /^[a-zA-Z][a-zA-Z0-9 .-]{1,47}$/.test(name),
    "Use 2–48 characters, starting with a letter.",
  );
  return name;
};
export function initial(ctx) {
  return (ctx.org.governance ??= {
    display: ctx.scope.organization,
    members: [],
    roles: [
      {
        name: "Developer",
        description: "Read releases, health, logs and web capacity",
        rights: ["health", "logs", "release", "compute"],
        builtIn: true,
      },
      {
        name: "Observer",
        description: "Health and release history",
        rights: ["health", "release"],
        builtIn: true,
      },
      {
        name: "On call",
        description: "Inspect, recover and adjust scoped workloads",
        rights: [...allRights],
        builtIn: true,
      },
    ],
    sso: {
      domain: "",
      method: "",
      defaultRole: "Developer",
      blocked: [],
      alternate: false,
    },
    requests: [],
    secrets: [],
    enforce: "Require multi-factor authentication",
  });
}
export const uniqueMember = (g, email) =>
  ensure(
    !g.members.some((m) => m.email === email && m.status !== "Removed"),
    "A membership or invitation already exists.",
    409,
  );
export function provision(g, s, v, status) {
  const email = fixtureEmail(v.email);
  uniqueMember(g, email);
  ensure(
    g.roles.some((r) => r.name === v.role) &&
      Object.hasOwn(ceilings, v.ceiling),
    "Choose a valid role and IAM ceiling.",
  );
  const member = {
    email,
    id: "member-" + randomUUID(),
    scope: s.id,
    appId: s.appId,
    role: v.role,
    ceiling: v.ceiling,
    reach: v.reach,
    previews: !!v.previews,
    allow: [],
    deny: [],
    status,
  };
  g.members.push(member);
  return member;
}
const permissions = (g, m) =>
  rights(g, m)
    .map((k) => abilities[k])
    .join(", ") || "Overview only";
const noMember = "Choose an active member first.";
const unavailable = (items, reason) =>
  items.length ? {} : { disabled: reason };
export function access(ctx, g) {
  const { scope: s, scopes } = ctx;
  const change = (...args) =>
    action(...args.slice(0, 5), { roles: admin, ...args[5] });
  const roleNames = g.roles.map((r) => r.name),
    custom = g.roles.filter((r) => !r.builtIn);
  const editable = select(
    "role",
    "Custom role",
    custom.map((r) => r.name),
  );
  const choices = allRights.map((k) => toggle(k, abilities[k], k === "health"));
  const readProfile = (v) => {
    const keys = allRights.filter((k) => v[k]);
    ensure(keys.length, "Select at least one permission.");
    for (const [key, parent] of [
      ["rollback", "release"],
      ["scale", "compute"],
      ["retry", "queues"],
    ]) {
      ensure(
        !keys.includes(key) || keys.includes(parent),
        "Include the corresponding read permission for " + abilities[key] + ".",
      );
    }
    ensure(
      v.description.length <= 140,
      "Keep the description within 140 characters.",
    );
    return { description: v.description, rights: keys };
  };
  const description = text(
    "description",
    "Role description",
    "Inspect service health",
  );
  const affected = (role) =>
    g.members.filter((m) => m.role === role && m.status !== "Removed");
  const findRole = (name) => {
    const r = custom.find((r) => r.name === name);
    ensure(r, "Select an existing custom role.", 409);
    return r;
  };
  const active = g.members.filter((m) => m.status === "Active");
  const pending = g.members.filter((m) => m.status === "Invited");
  const visible = g.members.filter((m) => m.status !== "Removed");
  const pick = (items) =>
    select(
      "member",
      "Member",
      items.map((m) => option(m.id, m.email)),
    );
  const find = (items, id) => {
    const m = items.find((m) => m.id === id);
    ensure(m, "The selected membership is no longer current.", 409);
    return m;
  };
  const scopeFields = [
    select("role", "Permission set", roleNames),
    select("ceiling", "Simulated IAM ceiling", Object.keys(ceilings)),
    select("reach", "Access scope", ["Environment", "Application"]),
    toggle("previews", "Include previews of this environment", false, {
      when: { key: "reach", value: "Environment" },
    }),
  ];
  const assignment = (v) => ({
    target:
      s.project +
      " / " +
      s.app +
      (v.reach === "Environment" ? " / " + s.environment : ""),
    changes: {
      "Preview access":
        v.previews || v.reach === "Application" ? "Included" : "Excluded",
      "Eligible permissions": permissions(g, { ...v, allow: [], deny: [] }),
    },
  });
  const members = {
    id: "members",
    title: "Members",
    group: "Access",
    description:
      "Invite a fixture identity. An accepted member appears in the simulation role picker. Test that identity in its assigned environments.",
    roles: admin,
    facts: {
      Project: s.project,
      Active: String(active.length),
      Pending: String(pending.length),
      Authorization: "Role and individual exceptions, limited by simulated IAM",
    },
    sections: [
      section(
        "Memberships",
        g.members.map((m) => {
          const t = scopes.find((x) =>
            m.reach === "Application" ? x.appId === m.appId : x.id === m.scope,
          );
          const exists = m.status !== "Removed";
          return row(
            m.id,
            {
              Email: m.email,
              Role: m.role,
              Scope: t
                ? t.app +
                  " · " +
                  (m.reach === "Application"
                    ? "All environments"
                    : t.environment)
                : "Retired",
              Previews:
                m.previews || m.reach === "Application"
                  ? "Included"
                  : "Excluded",
            },
            {
              status: exists && !t ? "Scope retired" : m.status,
              details: {
                member: m.id,
                scope: m.scope,
                applicationId: m.appId,
                ceiling: m.ceiling,
                allow: m.allow,
                deny: m.deny,
                permissions: exists ? rights(g, m) : [],
                effectiveAccess:
                  m.status === "Active" && !!t ? permissions(g, m) : "None",
              },
              links:
                m.status === "Invited"
                  ? [launch("Respond", "respond-invitation", { member: m.id })]
                  : m.status === "Active"
                    ? [
                        launch("Change role or scope", "revise-member", {
                          member: m.id,
                          role: m.role,
                          ceiling: m.ceiling,
                          reach: m.reach,
                          previews: m.previews,
                        }),
                        launch("Set exception", "member-exception", {
                          member: m.id,
                        }),
                      ]
                    : [],
            },
          );
        }),
        { empty: "No invitations or collaborators yet." },
      ),
    ],
    links: [
      go("Manage permission sets", "permission-sets"),
      go("Single sign-on", "identity"),
    ],
    actions: [
      change(
        "invite-member",
        "Invite member",
        "No email will be sent. Use a disposable .test or .invalid address.",
        [
          text("email", "Example email", "developer@company.test"),
          ...scopeFields,
        ],
        (v) => {
          provision(g, s, v, "Invited");
          return result(
            "Invitation pending",
            "Choose Respond to test acceptance or decline. The invitation grants no access yet.",
            { status: "pending" },
          );
        },
        {
          preview: (v) => {
            uniqueMember(g, fixtureEmail(v.email));
            return assignment(v);
          },
        },
      ),
      change(
        "respond-invitation",
        "Respond to invitation",
        "Simulate acceptance or decline by the verified recipient.",
        [pick(pending), select("decision", "Response", ["Accept", "Decline"])],
        (v) => {
          const m = find(pending, v.member);
          m.status = v.decision === "Accept" ? "Active" : "Removed";
          return result(
            m.status === "Active"
              ? "Membership activated"
              : "Invitation declined",
            m.status === "Active"
              ? "Select the member in Change role or environment."
              : "The recipient has no new access.",
          );
        },
        unavailable(pending, "No outstanding invitations."),
      ),
      change(
        "revise-member",
        "Revise membership",
        "Assign to the current environment or its application. Existing exceptions are retained and limited by the new ceiling.",
        [pick(active), ...scopeFields],
        (v) => {
          const m = find(active, v.member);
          Object.assign(m, {
            role: v.role,
            ceiling: v.ceiling,
            reach: v.reach,
            scope: s.id,
            appId: s.appId,
            previews: !!v.previews,
          });
          return result("Membership updated", permissions(g, m));
        },
        {
          ...unavailable(active, noMember),
          preview: (v) => {
            const m = find(active, v.member),
              a = assignment(v);
            return {
              ...a,
              changes: {
                ...a.changes,
                "Previous assignment": m.scope + " · " + m.role,
                "After exceptions": permissions(g, { ...m, ...v }),
              },
            };
          },
        },
      ),
      change(
        "member-exception",
        "Individual permission",
        "Deny overrides role grants. A direct grant still requires the matching simulated IAM permission.",
        [
          pick(active),
          select(
            "capability",
            "Permission",
            allRights.map((k) => option(k, abilities[k])),
          ),
          select("decision", "Decision", ["Deny", "Allow", "Inherit"]),
        ],
        (v) => {
          const m = find(active, v.member),
            k = v.capability;
          ensure(
            v.decision !== "Allow" || ceilings[m.ceiling].includes(k),
            "This permission exceeds the member’s IAM ceiling.",
            403,
          );
          m.allow = m.allow.filter((i) => i !== k);
          m.deny = m.deny.filter((i) => i !== k);
          if (v.decision === "Allow") m.allow.push(k);
          if (v.decision === "Deny") m.deny.push(k);
          return result("Permission updated", permissions(g, m));
        },
        unavailable(active, noMember),
      ),
      change(
        "remove-member",
        "Remove membership",
        "Cancel the invitation or revoke this member’s sandbox URLs immediately. The identity provider is managed separately.",
        [pick(visible)],
        (v) => {
          const m = find(visible, v.member);
          m.status = "Removed";
          return result(
            "Access removed",
            "Existing reviews and direct environment links are invalid. Verify identity-provider assignment separately.",
          );
        },
        {
          ...unavailable(visible, "There are no members to remove."),
          destructive: true,
        },
      ),
    ],
  };
  const sets = {
    id: "permission-sets",
    title: "Permission sets",
    group: "Access",
    description:
      "Create a role from individual permissions. Built-in roles are fixed. Only the administrator can change grants.",
    roles: admin,
    sections: [
      section(
        "Organization roles",
        g.roles.map((r) =>
          row(
            r.name,
            {
              Role: r.name,
              Description: r.description,
              Members: String(affected(r.name).length),
            },
            {
              status: r.builtIn ? "Built in" : "Custom",
              details: {
                permissions: r.rights.map((k) => abilities[k]),
                affected: affected(r.name).map((m) => m.email),
              },
              links: r.builtIn
                ? []
                : [
                    launch("Edit", "edit-role", {
                      role: r.name,
                      description: r.description,
                      ...Object.fromEntries(
                        allRights.map((k) => [k, r.rights.includes(k)]),
                      ),
                    }),
                  ],
            },
          ),
        ),
      ),
    ],
    links: [go("Review members", "members")],
    actions: [
      change(
        "define-role",
        "New role",
        "Choose at least one capability.",
        [
          text("name", "Role name", "Service reviewer"),
          description,
          ...choices,
        ],
        (v) => {
          const name = label(v.name);
          ensure(
            !roleNames.some((x) => x.toLowerCase() === name.toLowerCase()),
            "Role name already in use.",
            409,
          );
          g.roles.push({ name, ...readProfile(v) });
          return result("Role created", "Assign the new set from Members.", {
            links: [go("Assign role", "members")],
          });
        },
      ),
      change(
        "edit-role",
        "Edit role",
        "Replace the role permissions for all assigned members.",
        [editable, description, ...choices],
        (v) => {
          const r = findRole(v.role);
          Object.assign(r, readProfile(v));
          return result(
            "Role updated",
            String(affected(v.role).length) + " memberships re-evaluated.",
          );
        },
        {
          rowOnly: true,
          ...unavailable(custom, "Create a custom role first."),
          preview: (v) => ({
            target: v.role,
            changes: {
              Members:
                affected(v.role)
                  .map((m) => m.email)
                  .join(", ") || "None",
              Before: findRole(v.role).rights.join(", "),
              After: readProfile(v).rights.join(", "),
            },
          }),
        },
      ),
      change(
        "delete-role",
        "Delete role",
        "Only unassigned custom roles can be removed.",
        [editable],
        (v) => {
          findRole(v.role);
          ensure(
            !affected(v.role).length && g.sso.defaultRole !== v.role,
            "Move all members, invitations and provisioning defaults first.",
            409,
          );
          g.roles = g.roles.filter((r) => r.name !== v.role);
          return result("Role removed", "No memberships were changed.");
        },
        {
          destructive: true,
          ...unavailable(custom, "Create a custom role first."),
        },
      ),
    ],
  };
  return [members, sets];
}
