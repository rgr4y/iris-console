import {
  action,
  admin,
  ensure,
  go,
  inspect,
  readers,
  result,
  row,
  section,
  select,
  toggle,
} from "../../server/lab/kit.js";
import { facts, settings } from "./common.js";

const providers = ["GitHub", "Self-hosted Git", "Slack fixture"];
const repositories = [
  {
    id: "notarydash/web",
    provider: "GitHub",
    permitted: ["admin", "operator", "viewer"],
  },
  {
    id: "notarydash/internal",
    provider: "GitHub",
    permitted: ["admin", "operator"],
  },
  {
    id: "platform/sandbox",
    provider: "Self-hosted Git",
    permitted: ["admin", "operator"],
  },
  {
    id: "platform/restricted",
    provider: "Self-hosted Git",
    permitted: ["admin"],
  },
];
const providerField = () => select("provider", "Provider", providers);
const data = (ctx) =>
  (settings(ctx).providers ??= {
    connections: {},
    authorizations: {},
    imported: [],
    provisioned: [],
  });
function connection(data, provider) {
  return data.connections[provider]?.state ?? "Disconnected";
}
function authorize(data, role, provider) {
  return (
    data.authorizations[role]?.[provider]?.state === "Authorized" &&
    data.authorizations[role]?.[provider]?.generation ===
      data.connections[provider]?.generation
  );
}
function allowedRepos(ctx, state) {
  return repositories.filter(
    ({ id, provider, permitted }) =>
      permitted.includes(ctx.role) &&
      connection(state, provider) === "Connected" &&
      authorize(state, ctx.role, provider) &&
      (ctx.scope.project === "notarydash" || id === "platform/sandbox"),
  );
}
export function providerViews(ctx) {
  const state = data(ctx);
  const available = allowedRepos(ctx, state);
  const overview = {
    id: "integrations",
    group: "Integrations",
    title: "Integrations",
    description:
      "Review organization connections, delegated permissions and local provider outcomes.",
    facts: facts(ctx),
    sections: [
      section(
        "Provider status",
        providers.map((provider) =>
          row(provider, {
            Provider: provider,
            Connection: connection(state, provider),
            Authorization: authorize(state, ctx.role, provider)
              ? "User authorized"
              : "User authorization unavailable",
          }),
        ),
      ),
    ],
    links: [
      go("Source control and repository access", "source-provider-access"),
      go("Transactional email", "transactional-email"),
      go("Deployment webhooks", "deployment-webhooks"),
      go("Shared Slack event routing", "shared-slack-routing"),
      go("API and MCP access", "api-mcp-access"),
      go("Model gateway", "model-gateway"),
      go("Provisioning and plan eligibility", "integration-eligibility"),
    ],
    actions: [
      action(
        "connect-fixture-integration",
        "Manage provider connection",
        "Review organization- and user-level access and a deterministic fixture response.",
        [
          providerField(),
          select("operation", "Operation", [
            "Connect",
            "Reauthorize",
            "Disconnect",
          ]),
          select("approval", "Fixture response", [
            "Approved",
            "Permission denied",
            "Provider unavailable",
          ]),
          toggle(
            "enterprisePrerequisites",
            "Self-hosted fixture prerequisites verified",
            false,
            { when: { key: "provider", value: "Self-hosted Git" } },
          ),
        ],
        ({ provider, operation, approval, enterprisePrerequisites }) => {
          const previous = state.connections[provider];
          if (operation === "Disconnect") {
            state.connections[provider] = {
              state: "Disconnected",
              generation: (previous?.generation ?? 0) + 1,
            };
            return result(
              "Provider disconnected",
              "Read-back confirmed user grants from the prior generation no longer authorize access.",
            );
          }
          if (provider === "Self-hosted Git")
            ensure(
              enterprisePrerequisites,
              "Verify instance ownership, trusted TLS and repository authorization first.",
              409,
            );
          if (approval !== "Approved")
            return result(
              "Provider authorization unsuccessful",
              approval + ".",
              {
                status:
                  approval === "Provider unavailable" ? "unknown" : "failed",
              },
            );
          state.connections[provider] = {
            state: "Connected",
            generation: (previous?.generation ?? 0) + 1,
          };
          return result(
            "Provider connection verified",
            "Read-back confirmed the organization connection. User grants require authorization for this generation.",
          );
        },
        {
          roles: admin,
          preview: ({ provider, operation }) => ({
            target: ctx.scope.organization + " · " + provider,
            summary: operation + " the simulated organization connection.",
            warnings: ["No real provider permission is requested."],
            changes: {
              Tenant: ctx.scope.organization,
              "Requested fixture access":
                provider === "Slack fixture"
                  ? "Enumerate approved destinations and post fixture messages"
                  : "Read repository metadata through scoped user grants",
            },
          }),
        },
      ),
      action(
        "probe-fixture-integration",
        "Test provider connection",
        "Check the connected fixture's acknowledgment without altering external services.",
        [
          providerField(),
          select("response", "Fixture response", [
            "Acknowledged",
            "Permission denied",
            "Timed out",
          ]),
        ],
        ({ provider, response }) => {
          if (connection(state, provider) !== "Connected")
            return inspect(
              "Fixture provider disconnected",
              "Connect the organization provider before testing.",
              { status: "failed" },
            );
          return inspect("Fixture connection test", response, {
            status:
              response === "Acknowledged"
                ? "inspected"
                : response === "Timed out"
                  ? "unknown"
                  : "failed",
            facts: { ...facts(ctx), Provider: provider, Response: response },
          });
        },
        { roles: readers, readOnly: true },
      ),
    ],
  };
  const source = {
    id: "source-provider-access",
    group: "Integrations",
    title: "Source provider access",
    description:
      "Authorize a user separately from the organization connection and inspect only repositories the user can read.",
    facts: facts(ctx),
    sections: [
      section(
        "Visible repositories",
        available.map(({ id, provider }) =>
          row(id, {
            Repository: id,
            Provider: provider,
            Scope: ctx.scope.project,
          }),
        ),
        {
          empty:
            "Connect an organization provider and authorize the simulated identity.",
        },
      ),
      section(
        "Imported repository projections",
        state.imported
          .filter(
            (entry) =>
              entry.scope === ctx.scope.id &&
              available.some(({ id }) => entry.repository === id),
          )
          .map((entry) =>
            row(entry.repository, {
              Repository: entry.repository,
              Revision: entry.revision,
              Environment: ctx.scope.environment,
            }),
          ),
      ),
    ],
    actions: [
      action(
        "authorize-fixture-source-user",
        "Manage source user authorization",
        "Authorize, reauthorize or revoke the current role's repository grant.",
        [
          select("provider", "Source provider", providers.slice(0, 2)),
          select("operation", "Operation", [
            "Authorize",
            "Reauthorize",
            "Revoke",
          ]),
          select("response", "Fixture response", [
            "Approved",
            "User permission denied",
          ]),
        ],
        ({ provider, operation, response }) => {
          ensure(
            connection(state, provider) === "Connected",
            "The organization source connection is unavailable.",
            409,
          );
          const grants = (state.authorizations[ctx.role] ??= {});
          if (operation === "Revoke") {
            delete grants[provider];
            return result(
              "User grant revoked",
              "Read-back confirmed provider repositories are no longer visible to this identity.",
            );
          }
          if (response === "User permission denied")
            return result(
              "User grant denied",
              "The fixture provider denied this identity.",
              { status: "failed" },
            );
          grants[provider] = {
            state: "Authorized",
            generation: state.connections[provider].generation,
          };
          return result(
            "User grant verified",
            "Read-back filtered provider repositories to this member's permission and organization.",
            {
              facts: {
                Visible: String(
                  allowedRepos(ctx, state).filter(
                    (entry) => entry.provider === provider,
                  ).length,
                ),
              },
            },
          );
        },
        { roles: readers },
      ),
      action(
        "import-fixture-repository",
        "Import visible repository",
        "Project an authorized repository into the selected environment without cloning or secrets.",
        [
          select(
            "repository",
            "Repository",
            available.map(({ id }) => id),
          ),
        ],
        ({ repository }) => {
          ensure(
            allowedRepos(ctx, state).some(({ id }) => id === repository),
            "Repository not available to this identity.",
            403,
          );
          if (
            !state.imported.some(
              (entry) =>
                entry.repository === repository && entry.scope === ctx.scope.id,
            )
          )
            state.imported.push({
              repository,
              scope: ctx.scope.id,
              revision: "fixture-main",
            });
          return result(
            "Repository fixture imported",
            "Read-back confirmed source metadata in the active environment.",
          );
        },
        available.length
          ? {}
          : {
              disabled:
                "Authorize a source user with visible repositories first.",
            },
      ),
    ],
  };
  const plans = {
    id: "integration-eligibility",
    group: "Integrations",
    title: "Provider plan and provisioning",
    description:
      "Compare gated features and rehearse startup and cleanup ownership under a simulated plan.",
    facts: facts(ctx),
    sections: [
      section("Plan gates", [
        row("gateway", {
          Feature: "Model Gateway",
          Status: settings(ctx).gateway?.entitlement ?? "Waitlist",
          Alternative: "Vertex AI via an approved provider review",
        }),
        row("private-cloud", {
          Feature: "Private networking",
          Status:
            ctx.scope.project === "notarydash"
              ? "Enterprise evaluation required"
              : "Unavailable",
          Alternative: "Existing VPC connectivity review",
        }),
      ]),
      section(
        "Provisioning trials",
        state.provisioned
          .filter((entry) => entry.scope === ctx.scope.id)
          .map((entry) =>
            row(
              entry.id,
              {
                Plan: entry.plan,
                Resource: entry.resource,
                Startup: entry.owner,
                Cleanup: entry.cleanup,
              },
              { status: entry.state },
            ),
          ),
        { empty: "No fixture trial recorded." },
      ),
    ],
    links: [
      go("Review source authorization", "source-provider-access"),
      go("Review gateway entitlement", "model-gateway"),
      go("Inspect sandbox networking", "domains"),
    ],
    actions: [
      action(
        "review-fixture-provisioning",
        "Review provisioning trial",
        "Evaluate plan, resource, billing ownership and cleanup prerequisites without provisioning a real resource.",
        [
          select("plan", "Plan", ["Preview", "Enterprise"]),
          select("resource", "Resource", ["Build runner", "Private connector"]),
          select("owner", "Startup and billing owner", [
            "Platform on-call",
            "FinOps review",
          ]),
          select("cleanup", "Cleanup owner", [
            "Platform on-call",
            "FinOps review",
          ]),
          select("response", "Fixture readiness", [
            "Ready",
            "Capacity unavailable",
          ]),
        ],
        ({ plan, resource, owner, cleanup, response }) => {
          ensure(
            allowedRepos(ctx, state).length,
            "Authorize a supported source repository first.",
            409,
          );
          ensure(
            resource !== "Private connector" || plan === "Enterprise",
            "Private connectivity requires Enterprise eligibility.",
            409,
          );
          if (response === "Capacity unavailable")
            return result(
              "Trial unavailable",
              "The fixture provider reported no provisioning capacity.",
              { status: "unknown" },
            );
          const id = "trial-" + (state.provisioned.length + 1);
          state.provisioned.push({
            id,
            scope: ctx.scope.id,
            plan,
            resource,
            owner,
            cleanup,
            state: "Review complete",
          });
          return result(
            "Provisioning plan recorded",
            "Startup and cleanup responsibility are confirmed. No external trial was started.",
            {
              facts: {
                ...facts(ctx),
                Trial: id,
                Startup: owner,
                Cleanup: cleanup,
                Billing: "Simulated only",
              },
            },
          );
        },
      ),
      action(
        "remove-fixture-provisioning",
        "Close fixture trial review",
        "Mark the selected environment's review closed and retain its cleanup responsibility.",
        [
          select(
            "trial",
            "Trial",
            state.provisioned
              .filter(
                (entry) =>
                  entry.scope === ctx.scope.id && entry.state !== "Closed",
              )
              .map(({ id }) => id),
          ),
        ],
        ({ trial }) => {
          const entry = state.provisioned.find(
            ({ id, scope }) => id === trial && scope === ctx.scope.id,
          );
          ensure(entry, "Select a trial in the current environment.", 403);
          entry.state = "Closed";
          return result(
            "Trial review closed",
            "Cleanup ownership remains in history. No provider resource was deleted.",
          );
        },
        { destructive: true },
      ),
    ],
  };
  return [overview, source, plans];
}
