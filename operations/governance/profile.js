import {
  action,
  ensure,
  everyone,
  go,
  launch,
  option,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
import { label, fixtureEmail } from "./access.js";
const access = ["No access", "Read only", "Read and write", "Full access"];
export function profile(ctx) {
  const s = ctx.scope;
  const scopes = [...new Set(ctx.scopes.map((x) => x.project))];
  const user = (ctx.account.personal ??= {
    name: "Example " + ctx.role,
    email: ctx.role + "@company.test",
    next: "",
    photo: "Initials",
    attribution: "Commit author",
    sort: "Application",
    clients: [
      {
        id: "cli",
        name: "CLI",
        used: "2026-09-30T17:30:00Z",
        generation: 1,
        grants: { [s.project]: "Read only" },
      },
      {
        id: "editor",
        name: "Editor extension",
        used: "2026-10-02T18:10:00Z",
        generation: 1,
        grants: { [s.project]: "Read only" },
      },
    ],
  });
  // Seed only the first organization. A later visit never restores a revoked grant.
  const organizations = (c) =>
    Object.keys(c.grants).filter((k) => c.grants[k] !== "No access");
  const effective = (c) => {
    if (c.revoked) return "Revoked";
    const ceiling = ctx.role === "admin" ? 3 : ctx.role === "operator" ? 2 : 1;
    return access[
      Math.min(ceiling, access.indexOf(c.grants[s.project] ?? "No access"))
    ];
  };
  const target = (c) => ({
    client: c.id,
    generation: c.generation,
    effectiveAccess: effective(c),
    project: s.project,
    grants: c.grants,
  });
  const list = [...user.clients];
  list.sort((a, b) =>
    user.sort === "Last use"
      ? b.used.localeCompare(a.used)
      : user.sort === "Organizations"
        ? organizations(b).length - organizations(a).length
        : a.name.localeCompare(b.name),
  );
  const app = select(
    "client",
    "Application",
    user.clients.map((c) => option(c.id, c.name)),
  );
  const change = (...args) =>
    action(...args.slice(0, 5), { roles: everyone, ...args[5] });
  const editor = {
    id: "profile",
    group: "Account",
    title: "Personal profile",
    description:
      "Manage a training identity. These details never replace the verified email from Google.",
    roles: everyone,
    facts: {
      Name: user.name,
      Email: user.email,
      "Pending email": user.next || "None",
      Attribution: user.attribution,
      Photo: user.photo,
    },
    sections: [],
    links: [go("Authorized applications", "clients")],
    actions: [
      change(
        "account-edit",
        "Edit profile",
        "Email changes require a separate verification step.",
        [
          text("name", "Display name", user.name),
          text("email", "Example email", user.email),
          select(
            "photo",
            "Photo",
            ["Initials", "Violet iris", "Blue horizon"],
            user.photo,
          ),
          select(
            "attribution",
            "Deployment attribution",
            ["Commit author", "Profile"],
            user.attribution,
          ),
        ],
        (v) => {
          const next = fixtureEmail(v.email);
          user.name = label(v.name);
          user.photo = v.photo;
          user.attribution = v.attribution;
          user.next = next !== user.email ? next : "";
          return result(
            user.next ? "Email verification pending" : "Profile updated",
            user.next
              ? "The current email remains active until you verify the change."
              : "Profile preferences saved.",
            { status: user.next ? "pending" : "verified" },
          );
        },
      ),
      change(
        "verify-email",
        "Check email verification",
        "Exercise the pending email verification without sending mail.",
        [
          select("check", "Verification result", [
            "Confirmed",
            "Expired",
            "Wrong address",
          ]),
        ],
        (v) => {
          ensure(user.next, "No email verification is pending.", 409);
          if (v.check !== "Confirmed")
            return result(
              "Verification failed",
              "The previous address is still active. Retry with a matching verification.",
              { status: "failed" },
            );
          user.email = user.next;
          user.next = "";
          return result(
            "Email verified",
            "The new fixture address is now active.",
          );
        },
        {
          disabled: user.next ? undefined : "No pending change.",
          preview: () => ({ target: user.next }),
        },
      ),
    ],
  };
  const clients = {
    id: "clients",
    group: "Account",
    title: "Authorized applications",
    description:
      "Access is limited by the selected member’s permissions. Revoking a client invalidates all of its training grants, including other organizations.",
    roles: everyone,
    facts: { Project: s.project, Sort: user.sort },
    sections: [
      section(
        "Connected clients",
        list.map((c) =>
          row(
            c.id,
            {
              Application: c.name,
              Organizations: organizations(c).join(", ") || "None",
              "Last used": c.used,
              Effective: effective(c),
            },
            {
              details: target(c),
              status: c.revoked
                ? "Revoked"
                : effective(c) === "No access"
                  ? "No project access"
                  : "Connected",
              links: c.revoked
                ? [launch("Reconnect", "client-reconnect", { client: c.id })]
                : [
                    launch("Edit access", "client-grant", {
                      client: c.id,
                      access: c.grants[s.project] ?? "No access",
                    }),
                    launch("Revoke", "client-revoke", { client: c.id }),
                  ],
            },
          ),
        ),
      ),
    ],
    links: [go("Personal profile", "profile")],
    actions: [
      change(
        "client-sort",
        "Sort applications",
        "Order the list without changing authorization.",
        [
          select(
            "sort",
            "Sort by",
            ["Application", "Organizations", "Last use"],
            user.sort,
          ),
        ],
        (v) => {
          user.sort = v.sort;
          return result(
            "Order updated",
            "Sorted by " + v.sort.toLowerCase() + ".",
          );
        },
      ),
      change(
        "client-grant",
        "Edit access",
        "Update just this client’s grant for the current project.",
        [app, select("access", "Grant", access)],
        (v) => {
          const c = list.find((c) => c.id === v.client);
          ensure(
            c && !c.revoked && scopes.includes(s.project),
            "This grant has been revoked. Reconnect explicitly.",
            409,
          );
          c.grants[s.project] = v.access;
          c.generation++;
          return result(
            "Grant updated",
            "Previous client tokens are invalid.",
            { facts: { Project: s.project, Effective: effective(c) } },
          );
        },
        {
          preview: (v) => ({
            target: v.client + " / " + s.project,
            changes: {
              "Existing grant":
                list.find((c) => c.id === v.client)?.grants[s.project] ??
                "No access",
            },
          }),
        },
      ),
      change(
        "client-revoke",
        "Revoke client",
        "Invalidate this client across all organizations. Other clients keep their grants.",
        [app],
        (v) => {
          const c = list.find((c) => c.id === v.client);
          ensure(
            c && !c.revoked,
            "This connection has already been revoked.",
            409,
          );
          c.revoked = true;
          c.grants = {};
          c.generation++;
          return result(
            "Client revoked",
            "Earlier tokens and grants are invalid across every project for this client.",
          );
        },
        {
          destructive: true,
          preview: (v) => ({
            target: v.client,
            changes: {
              Projects:
                organizations(list.find((c) => c.id === v.client)).join(", ") ||
                "None",
            },
          }),
        },
      ),
      change(
        "client-reconnect",
        "Reconnect client",
        "Issue a fresh read-only fixture grant for this project alone.",
        [app],
        (v) => {
          const c = list.find((c) => c.id === v.client);
          ensure(c?.revoked, "The application is already connected.", 409);
          c.revoked = false;
          c.grants = { [s.project]: "Read only" };
          c.generation++;
          return result(
            "Client reconnected",
            "Only " + s.project + " has a new read grant.",
          );
        },
        { rowOnly: true },
      ),
    ],
  };
  return [editor, clients];
}
