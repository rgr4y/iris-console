import {
  action,
  admin,
  ensure,
  go,
  manage,
  now,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";
import { authorized, world, roleOptions } from "../../server/lab/sample.js";
export function views(ctx) {
  const { scope, state, role } = ctx;
  const drill = (state.validation ??= {
    size: 1,
    completed: [],
    phase: "Not started",
    route: "Baseline",
    history: [],
  });
  const record = (title, note) => {
    drill.history.unshift({
      id: now() + "-" + drill.history.length,
      title,
      note,
      role,
    });
    drill.history = drill.history.slice(0, 25);
  };
  function capacity(key) {
    if (!drill.completed.includes(key)) {
      ensure(drill.size < 10, "The drill has reached its capacity limit.", 409);
      drill.size += 1;
      drill.completed.push(key);
      record("Capacity read back", key + " · " + drill.size + " instances");
    }
    return result(
      "Capacity reconciled",
      "This request key can only change capacity once.",
      { facts: { Capacity: String(drill.size), Request: key } },
    );
  }
  const pilotOnly = () =>
    ensure(
      scope.environment !== "Production",
      "Select a non-production environment for a rehearsal.",
      403,
    );
  const auditReady = () =>
    ctx.events.some((e) => e.action === "rehearse" && e.result === "verified");
  const pilotReady = () =>
    drill.boundary &&
    drill.canceled &&
    auditReady() &&
    !drill.pending &&
    drill.completed.length;
  const routeFacts = () => ({
    Route: drill.route,
    Target: scope.resource,
    Revision: scope.revision,
    "Production release": "Not authorized",
  });
  return [
    {
      id: "readiness",
      group: "Validation",
      title: "Release readiness",
      description:
        "Exercise access and rollback on a disposable copy. These results never authorize a production release.",
      facts: {
        "Pilot route": drill.route,
        "Trial capacity": String(drill.size),
        Status: drill.phase,
      },
      notice:
        scope.environment === "Production"
          ? "Production smoke tests are outside this sandbox. Choose Development to rehearse a rollout."
          : undefined,
      sections: [
        section("Evidence", [
          row(
            "boundary",
            {
              Check: "Account boundary",
              Evidence:
                drill.boundary?.Entitlement ||
                "Test the same service name across two projects",
            },
            {
              status: drill.boundary ? "Captured" : "Needed",
              details: drill.boundary,
            },
          ),
          row(
            "audit",
            {
              Check: "Audit trail",
              Evidence: drill.completed.length + " reconciled request(s)",
            },
            { status: auditReady() ? "Captured" : "Needed" },
          ),
          row(
            "cancel",
            {
              Check: "Recovery",
              Evidence:
                "Queue a delayed request and cancel it before reconciliation",
            },
            { status: drill.canceled ? "Captured" : "Needed" },
          ),
          row(
            "pilot",
            { Check: "Pilot", Evidence: drill.phase },
            {
              status: drill.route,
              tone: drill.route === "Candidate" ? "warning" : "neutral",
              details: routeFacts(),
            },
          ),
        ]),
        section(
          "Rehearsal history",
          drill.history.map((e) =>
            row(e.id, { Check: e.title, Observation: e.note, Role: e.role }),
          ),
          { empty: "Start with an account boundary check." },
        ),
      ],
      links: [
        go("Service mappings", "applications"),
        go("Review releases", "deployments"),
      ],
      actions: [
        action(
          "check-boundary",
          "Check access",
          "Compare access to same-named service fixtures in NotaryDash and Acme. Entitlement is independent of identity.",
          [
            select("account", "Simulated account", roleOptions),
            select("plan", "Subscription", [
              "Starter",
              "Business",
              "Enterprise",
            ]),
            select("feature", "Feature", [
              "Single sign-on",
              "Private networking",
              "Private cloud",
            ]),
            select("setup", "Organization state", [
              "Unconfigured",
              "Waitlisted",
              "Enabled",
            ]),
          ],
          (v) => {
            const pair = world();
            const permitted = authorized(pair, v.account);
            const same = pair.scopes.filter((s) =>
              s.resource.endsWith("/notarydash-web"),
            );
            ensure(
              same.length === 2 &&
                new Set(same.map((s) => s.resource)).size === 2,
              "Inconsistent service identities.",
              409,
            );
            const entitlement =
              v.plan === "Starter" ||
              (v.feature === "Private cloud" && v.plan !== "Enterprise")
                ? "Plan restricted"
                : !manage.includes(v.account)
                  ? "Role restricted"
                  : v.setup;
            const facts = {
              "Allowed stages": String(permitted.length),
              "Other project": permitted.some((s) => s.project === "acme-labs")
                ? "Allowed"
                : "Denied",
              Entitlement: entitlement,
              Role: v.account,
              Plan: v.plan,
              Feature: v.feature,
            };
            drill.boundary = facts;
            record("Access checked", v.account + " · " + entitlement);
            return result(
              "Boundary check recorded",
              "A matching service name alone never grants access.",
              {
                facts,
                sections: [
                  section(
                    "Service comparison",
                    same.map((s) =>
                      row(
                        s.id,
                        { Project: s.project, Service: "notarydash-web" },
                        {
                          status: permitted.includes(s) ? "Allowed" : "Denied",
                        },
                      ),
                    ),
                  ),
                ],
              },
            );
          },
        ),
        action(
          "rehearse",
          "Rehearse operation",
          "Increase a disposable service by one instance. Reusing a completed request key cannot apply it twice.",
          [
            select("outcome", "Provider behavior", [
              "Applied",
              "Delayed",
              "Access denied",
              "Blocked dependency",
              "Uncertain",
            ]),
            text("key", "Request key", "drill-" + (drill.completed.length + 1)),
          ],
          (v) => {
            ensure(
              /^[a-zA-Z0-9-]{3,48}$/.test(v.key),
              "Use 3–48 letters, digits or dashes.",
            );
            ensure(!drill.pending, "Resolve the pending operation first.", 409);
            ensure(
              v.outcome !== "Access denied",
              "The simulated provider denied this request.",
              403,
            );
            ensure(
              v.outcome !== "Blocked dependency",
              "A dependent worker is still draining.",
              409,
            );
            if (drill.completed.includes(v.key)) return capacity(v.key);
            if (v.outcome === "Uncertain")
              return result(
                "Read-back unavailable",
                "No success recorded. Check capacity before retrying this key.",
                {
                  status: "unknown",
                  facts: { "Last observed": String(drill.size) },
                },
              );
            if (v.outcome === "Delayed") {
              drill.pending = v.key;
              record("Submitted", v.key);
              return result(
                "Rehearsal in progress",
                "Cancel or reconcile the pending request here.",
                { status: "pending", facts: { Request: v.key } },
              );
            }
            return capacity(v.key);
          },
        ),
        action(
          "resolve-drill",
          "Resolve rehearsal",
          "Read back the provider result or test cancellation.",
          [select("decision", "Decision", ["Cancel", "Reconcile"])],
          (v) => {
            ensure(drill.pending, "No pending rehearsal.", 409);
            const key = drill.pending;
            delete drill.pending;
            if (v.decision === "Reconcile") return capacity(key);
            drill.canceled = true;
            record("Canceled", key + " · capacity unchanged");
            return result(
              "Cancellation verified",
              "The pending change did not take effect.",
              { facts: { Capacity: String(drill.size) } },
            );
          },
          { disabled: drill.pending ? undefined : "No pending operation." },
        ),
        action(
          "pilot-start",
          "Start pilot",
          "Request approval for a candidate on the disposable service. Keep the baseline available.",
          [],
          () => {
            pilotOnly();
            ensure(
              pilotReady(),
              "Complete the access check, capacity read-back and cancellation drill first.",
              409,
            );
            ensure(
              drill.route === "Baseline" && drill.phase !== "Awaiting approval",
              "A pilot is already in progress.",
              409,
            );
            drill.phase = "Awaiting approval";
            drill.owner = role;
            drill.revision = scope.revision;
            record("Pilot submitted", scope.revision);
            return result(
              drill.phase,
              "A different sandbox role must approve. No traffic has moved.",
              { status: "pending", facts: routeFacts() },
            );
          },
          { roles: ["operator"] },
        ),
        action(
          "pilot-approve",
          "Approve pilot",
          "Move the disposable service to the candidate. Real traffic is unchanged.",
          [
            toggle(
              "confirmed",
              "I have reviewed the baseline and rollback route",
            ),
          ],
          (v) => {
            pilotOnly();
            ensure(
              drill.phase === "Awaiting approval" &&
                role !== drill.owner &&
                drill.revision === scope.revision &&
                pilotReady(),
              "Review a current independent operator request first.",
              409,
            );
            ensure(v.confirmed, "Confirm the rollback plan.");
            drill.phase = "Smoke test required";
            drill.route = "Candidate";
            record("Sandbox pilot approved", scope.revision);
            return result(
              drill.phase,
              "Run a smoke test or restore the baseline.",
              { status: "pending", facts: routeFacts() },
            );
          },
          { roles: admin, destructive: true },
        ),
        action(
          "pilot-smoke",
          "Run smoke test",
          "Simulate requests through the candidate. An unhealthy response restores the baseline.",
          [select("response", "Candidate response", ["Healthy", "Errors"])],
          (v) => {
            pilotOnly();
            ensure(
              drill.phase === "Smoke test required",
              "Approve a pilot first.",
              409,
            );
            const pass =
              v.response === "Healthy" && scope.revision === drill.revision;
            drill.route = pass ? "Candidate" : "Baseline";
            drill.phase = pass ? "Sandbox passed" : "Rolled back";
            record(
              drill.phase,
              pass ? "3 of 3 checks passed" : "Baseline restored and read back",
            );
            return result(
              drill.phase,
              "Disposable route verified. A real launch requires separate production evidence.",
              {
                facts: {
                  ...routeFacts(),
                  Homepage: pass ? "200" : "503",
                  Readiness: pass ? "200" : "Unready",
                  Assets: pass ? "200" : "Skipped",
                },
              },
            );
          },
        ),
        action(
          "pilot-undo",
          "Restore baseline",
          "Route only the disposable service back to the recorded baseline.",
          [],
          () => {
            ensure(
              drill.route === "Candidate" ||
                drill.phase === "Awaiting approval",
              "There is no active pilot.",
              409,
            );
            drill.route = "Baseline";
            drill.phase = "Rolled back";
            record("Recovered", drill.revision);
            return result(
              "Baseline verified",
              "Candidate is no longer receiving rehearsal traffic.",
              { facts: routeFacts() },
            );
          },
          { destructive: true },
        ),
      ],
    },
  ];
}
