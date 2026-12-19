import { randomUUID } from "node:crypto";
import {
  action,
  admin,
  ensure,
  go,
  inspect,
  now,
  number,
  option,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
import { fixtureEmail, label, provision } from "./access.js";

export function identity(ctx, g) {
  const { scope: s } = ctx,
    f = g.sso;
  const actionFor = (id, name, summary, fields, run, extra) =>
    action(id, name, summary, fields, run, { roles: admin, ...extra });
  const ssoMembers = g.members.filter((m) => m.source === "SSO");
  const domainField = text("domain", "Fixture work domain", "company.test", {
    description: "Use a disposable .test domain. Verification is simulated.",
  });
  const actorEmail = text(
    "email",
    "Example work email",
    "colleague@" + (f.domain || "company.test"),
  );
  const policy = {
    id: "identity",
    group: "Access",
    title: "Organization & SSO",
    description:
      "Iris administrators own app permissions. The organization identity team owns domain proof and provider sign-in. This rehearsal leaves Google login unchanged.",
    roles: admin,
    facts: {
      Organization: g.display,
      Project: s.project,
      Domain: f.domain || "Unverified",
      Provider: f.method || "Disconnected",
      "Recovery admin": f.alternate ? "Verified" : "Unverified",
      "First sign-in": f.defaultRole,
      Policy: g.enforce,
    },
    sections: [
      section(
        "Identity provider access",
        ssoMembers.map((m) =>
          row(m.id, {
            Address: m.email,
            Provider: !f.method
              ? "Disconnected"
              : f.blocked.includes(m.email)
                ? "Removed"
                : "Assigned",
            Membership: m.status,
            Role: m.role,
          }),
        ),
        { empty: "No SSO sign-ins yet." },
      ),
    ],
    links: [
      go("Organization members", "members"),
      go("Support requests", "support-access"),
    ],
    actions: [
      actionFor(
        "general-settings",
        "Edit organization",
        "Update the display name and fixture sign-in policy. The project identifier stays fixed.",
        [
          text("name", "Display name", g.display),
          select(
            "policy",
            "Required sign-in",
            ["Require multi-factor authentication", "Organization SSO"],
            g.enforce,
          ),
        ],
        (v) => {
          ensure(
            v.policy !== "Organization SSO" || (f.method && f.alternate),
            "Check the provider and verify an alternate administrator before requiring SSO.",
            409,
          );
          g.display = label(v.name);
          g.enforce = v.policy;
          return result("Organization updated", g.display + " · " + g.enforce, {
            facts: { Project: s.project },
          });
        },
        {
          preview: (v) => ({
            target: s.organization + " / " + s.project,
            changes: { "Current name": g.display, "Current policy": g.enforce },
          }),
        },
      ),
      actionFor(
        "prove-domain",
        "Verify domain",
        "Check an example domain challenge before connecting a provider.",
        [
          domainField,
          select("proof", "DNS response", [
            "Matched",
            "Missing",
            "Wrong challenge",
          ]),
        ],
        (v) => {
          ensure(
            /^[a-z][a-z0-9-]{1,42}\.test$/.test(v.domain),
            "Use a single example name under .test.",
          );
          ensure(!f.method, "Disconnect the current provider first.", 409);
          if (v.proof !== "Matched")
            return result(
              "Domain not verified",
              "The DNS record did not prove ownership.",
              { status: "failed" },
            );
          f.domain = v.domain;
          return result("Domain verified", "Configure SAML or OpenID Connect.");
        },
      ),
      actionFor(
        "enable-sso",
        "Connect provider",
        "A new verified identity starts in the selected environment under a read-only IAM ceiling.",
        [
          select("provider", "Protocol", ["OpenID Connect", "SAML"]),
          select(
            "role",
            "Default permission set",
            g.roles.map((r) => r.name),
            f.defaultRole,
          ),
          select("metadata", "Issuer and audience", ["Verified", "Mismatch"]),
        ],
        (v) => {
          ensure(
            f.domain && !f.method && v.metadata === "Verified",
            "Verify the domain and issuer before enabling sign-on.",
            409,
          );
          f.method = v.provider;
          f.defaultRole = v.role;
          return result(
            "Provider connected",
            v.provider +
              " · " +
              f.domain +
              " · " +
              f.defaultRole +
              ". Test a valid and an invalid assertion.",
          );
        },
        {
          disabled: !f.domain
            ? "Verify the work domain first."
            : f.method
              ? "Disconnect the existing provider before replacing it."
              : undefined,
        },
      ),
      actionFor(
        "simulate-sso",
        "Test SSO",
        "Validate the work address and provider assignment, then inspect the resulting organization membership.",
        [
          actorEmail,
          select("source", "Sign-in path", ["Identity provider", "Work email"]),
          select("assertion", "Provider assertion", [
            "Verified",
            "Expired",
            "Invalid audience",
            "Missing second factor",
          ]),
        ],
        (v) => {
          const email = fixtureEmail(v.email);
          ensure(
            f.method &&
              email.endsWith("@" + f.domain) &&
              !f.blocked.includes(email) &&
              v.assertion === "Verified",
            "The provider rejected this identity or assertion.",
            403,
          );
          const member = g.members.findLast((m) => m.email === email);
          if (member) {
            ensure(
              member.status === "Active" && member.source === "SSO",
              "This identity requires an administrator to review its membership.",
              403,
            );
            return result(
              "Returning member",
              "Sign-in succeeded. Existing membership and role were preserved.",
              { facts: { Role: member.role, Membership: member.id } },
            );
          }
          const m = provision(
            g,
            s,
            {
              email,
              role: f.defaultRole,
              reach: "Environment",
              ceiling: "Read only",
            },
            "Active",
          );
          m.source = "SSO";
          return result(
            "Member provisioned",
            "Verify the resulting grants by switching simulation role.",
            {
              facts: { Role: m.role, Environment: s.environment },
              links: [go("Inspect access", "members")],
            },
          );
        },
        { disabled: !f.method ? "Connect a provider first." : undefined },
      ),
      actionFor(
        "revoke-idp",
        "Remove provider assignment",
        "Deny the SSO path separately from revoking the Iris membership.",
        [
          select(
            "email",
            "Assigned work identity",
            ssoMembers
              .filter((m) => !f.blocked.includes(m.email))
              .map((m) => m.email),
          ),
        ],
        (v) => {
          ensure(f.method, "The connector is disconnected.", 409);
          f.blocked.push(v.email);
          return result(
            "Provider sign-in blocked",
            "Remove the membership separately to block direct application URLs.",
            { links: [go("Remove membership", "members")] },
          );
        },
        {
          destructive: true,
          disabled:
            !f.method || !ssoMembers.some((m) => !f.blocked.includes(m.email))
              ? "No assigned identities."
              : undefined,
        },
      ),
      actionFor(
        "verify-recovery",
        "Verify alternate admin",
        "Check a separate administrator sign-in independently of the provider.",
        [select("outcome", "Recovery check", ["Verified", "Denied"])],
        (v) => {
          f.alternate = v.outcome === "Verified";
          return result(
            f.alternate
              ? "Recovery path verified"
              : "Recovery path unavailable",
            f.alternate
              ? "A second administrator can sign in independently."
              : "Disconnect remains blocked.",
          );
        },
      ),
      actionFor(
        "disconnect-sso",
        "Disconnect SSO",
        "Preserve memberships. An alternate administrator must have signed in successfully.",
        [],
        () => {
          ensure(
            f.alternate && f.method,
            "Verify an alternate administrator before disconnecting.",
            409,
          );
          f.method = "";
          f.defaultRole = "Developer";
          f.domain = "";
          f.alternate = false;
          g.enforce = "Require multi-factor authentication";
          return result(
            "Provider disconnected",
            "SSO is disabled. Review active grants separately.",
          );
        },
        {
          destructive: true,
          disabled: !f.method ? "No provider connected." : undefined,
        },
      ),
    ],
  };
  const current = g.requests.filter((r) => r.scope === s.id);
  const waiting = current.filter((r) => r.status === "Pending");
  const active = (r) =>
    r.status === "Approved" && Date.parse(r.until) > Date.now();
  const choose = (items) =>
    select(
      "request",
      "Request",
      items.map((r) => option(r.id, r.principal + " · " + r.id.slice(0, 8))),
    );
  const support = {
    id: "support-access",
    group: "Access",
    title: "Support access",
    description:
      "Temporary read-only access to a single environment. A support request never creates a membership.",
    roles: admin,
    facts: { Environment: s.environment, Access: "Read service health only" },
    sections: [
      section(
        "Requests",
        current.map((r) =>
          row(
            r.id,
            {
              Principal: r.principal,
              Environment: s.environment,
              Expires: r.until || "Awaiting decision",
            },
            {
              status:
                r.status === "Approved" && !active(r) ? "Expired" : r.status,
              details: {
                id: r.id,
                resource: s.resource,
                requested: r.time,
                approvedUntil: r.until,
                capability: "health.read",
              },
            },
          ),
        ),
        { empty: "No requests yet." },
      ),
    ],
    actions: [
      actionFor(
        "support-request",
        "Simulate request",
        "Request temporary read-only service health access.",
        [
          select("principal", "Support identity", [
            "support@company.test",
            "incident@company.test",
          ]),
          number("minutes", "Grant duration in minutes", 30, 1, 120),
        ],
        (v) => {
          ensure(Number.isInteger(v.minutes), "Use whole minutes.");
          ensure(
            !current.some(
              (r) =>
                r.principal === v.principal &&
                (active(r) || r.status === "Pending"),
            ),
            "A request already exists.",
            409,
          );
          g.requests.push({
            ...v,
            id: randomUUID(),
            time: now(),
            scope: s.id,
            status: "Pending",
          });
          return result(
            "Request pending",
            "The principal has no access until approval.",
            { status: "pending" },
          );
        },
      ),
      actionFor(
        "support-decision",
        "Decide request",
        "Only the selected support identity may read health for this service.",
        [choose(waiting), select("decision", "Decision", ["Approve", "Deny"])],
        (v) => {
          const r = waiting.find((x) => x.id === v.request);
          ensure(r, "Request no longer pending.", 409);
          r.status = v.decision === "Approve" ? "Approved" : "Denied";
          if (r.status === "Approved")
            r.until = new Date(Date.now() + r.minutes * 60000).toISOString();
          return result(
            "Request " + r.status.toLowerCase(),
            r.until
              ? "Read-only health expires " + r.until
              : "No access granted.",
          );
        },
        {
          disabled: waiting.length
            ? undefined
            : "No request awaits a decision.",
          preview: (v) => {
            const r = waiting.find((x) => x.id === v.request);
            return {
              target: r.principal + " / " + s.resource,
              changes: {
                Permission: "Read service health",
                Duration: r.minutes + " minutes",
              },
            };
          },
        },
      ),
      actionFor(
        "support-probe",
        "Test support access",
        "Check the selected environment, capability and expiry.",
        [
          select("principal", "Support identity", [
            "support@company.test",
            "incident@company.test",
          ]),
          select("time", "Check time", ["Now", "After expiry"]),
          select("requestType", "Permission", [
            "Service health",
            "Logs",
            "Deployment",
          ]),
        ],
        (v) => {
          const allowed =
            v.time === "Now" &&
            v.requestType === "Service health" &&
            current.some((r) => active(r) && r.principal === v.principal);
          return inspect(
            "Support check",
            allowed
              ? "An unexpired scoped grant permits this read."
              : "No matching active grant.",
            {
              facts: {
                Access: allowed ? "Allowed" : "Denied",
                Target: s.resource,
              },
            },
          );
        },
        { readOnly: true },
      ),
      actionFor(
        "support-revoke",
        "Revoke support",
        "End access immediately.",
        [choose(current.filter(active))],
        (v) => {
          const r = current.find((r) => r.id === v.request && active(r));
          ensure(r, "No active grant remains.", 409);
          r.status = "Revoked";
          return result(
            "Support access revoked",
            "Verify denial with Test support access.",
          );
        },
        {
          destructive: true,
          disabled: current.some(active) ? undefined : "No active grants.",
        },
      ),
    ],
  };
  return [policy, support];
}
