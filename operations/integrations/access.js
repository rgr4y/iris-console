import {
  action,
  admin,
  ensure,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { authorized } from "../../server/lab/sample.js";
import { facts, scoped, settings } from "./common.js";

const principals = ["admin", "operator", "viewer"];
const modes = ["No access", "Read only", "Read and write"];
const grantsFor = (policy) => (policy.readOnly ? modes.slice(0, 2) : modes);
const memberScopes = (ctx, principal) =>
  principal ? authorized({ scopes: ctx.scopes }, principal) : [];
const memberCanReach = (ctx, principal, scope) =>
  memberScopes(ctx, principal).some(({ id }) => id === scope);
const accessData = (ctx) =>
  (settings(ctx).apiMcp ??= {
    readOnly: false,
    next: 1,
    tokens: [],
    history: [],
    grants: memberCanReach(ctx, "operator", ctx.scope.id)
      ? {
          operator: {
            mode: "Read and write",
            revoked: false,
            scope: ctx.scope.id,
          },
        }
      : {},
  });
const memberCeiling = (principal) =>
  principal === "viewer" ? "Read only" : "Read and write";
const testScope = (ctx) =>
  select(
    "scope",
    "Target environment",
    ctx.scopes.map(({ id, environment }) => ({
      value: id,
      label: environment + " · " + id,
    })),
    ctx.scope.id,
  );
function decision({
  ctx,
  protocol,
  state,
  client,
  principal,
  scope,
  operation,
  time,
}) {
  if (!client || client.revoked || client.mode === "No access")
    return "Client revoked or not authorized";
  if (protocol === "API token" && Date.parse(client.expires) <= time)
    return "API token expired";
  if (client.scope !== scope)
    return "Client scope does not include this environment";
  if (!memberCanReach(ctx, principal, scope))
    return "Underlying member cannot access this environment";
  if (operation === "Write" && memberCeiling(principal) !== "Read and write")
    return "Underlying member cannot write";
  if (operation === "Write" && protocol === "MCP grant" && state.readOnly)
    return "Organization policy denies agent writes";
  if (operation === "Write" && client.mode !== "Read and write")
    return "This client authorization is read only";
  return "Allowed";
}
export function apiAccess(ctx) {
  const state = accessData(ctx);
  const availablePrincipals = principals.filter(
    (principal) => memberScopes(ctx, principal).length,
  );
  const defaultPrincipal = availablePrincipals.includes("operator")
    ? "operator"
    : ctx.role;
  const visibleTokens = () =>
    state.tokens.filter(({ scope }) => scoped(ctx, scope));
  const visibleGrants = () =>
    Object.entries(state.grants).filter(([, grant]) =>
      scoped(ctx, grant.scope),
    );
  const expiry = () =>
    select("lifetime", "Expiry", ["1 hour", "24 hours", "7 days"]);
  const tokenItems = () =>
    visibleTokens().map(({ id, label }) => ({
      value: id,
      label: id + " · " + label,
    }));
  const active = (token) =>
    token.revoked
      ? "Revoked"
      : Date.parse(token.expires) <= Date.now()
        ? "Expired"
        : "Active";
  const credentials = section(
    "API token metadata",
    visibleTokens().map((token) =>
      row(
        token.id,
        {
          Token: token.label,
          Principal: token.principal,
          Scope: token.scope,
          Expiry: token.expires,
        },
        {
          status: active(token),
          details: { permissions: token.mode, issued: token.issued },
        },
      ),
    ),
    { empty: "No fixture tokens issued." },
  );
  return {
    id: "api-mcp-access",
    group: "Integrations",
    title: "API and MCP access",
    roles: admin,
    description:
      "Review token metadata, agent policy, personal grants and member permissions independently.",
    facts: {
      ...facts(ctx),
      "Organization policy": state.readOnly
        ? "Read-only MCP connections enforced"
        : "MCP write grants may be authorized",
    },
    sections: [
      credentials,
      section(
        "Personal MCP grants",
        visibleGrants().map(([principal, grant]) =>
          row(
            principal,
            {
              Principal: principal,
              Authorization: grant.mode,
              Environment: grant.scope,
              "Member permissions": memberCeiling(principal),
            },
            { status: grant.revoked ? "Revoked" : "Active" },
          ),
        ),
      ),
      section(
        "Recent access decisions",
        state.history
          .filter(({ scope }) => scoped(ctx, scope))
          .map((event, index) =>
            row(
              index,
              {
                Protocol: event.protocol,
                Principal: event.principal,
                Target: event.scope,
                Reason: event.verdict,
              },
              {
                status: event.verdict === "Allowed" ? "Allowed" : "Denied",
                details: { time: event.time, operation: event.operation },
              },
            ),
          ),
        { empty: "No simulated decisions recorded." },
      ),
    ],
    actions: [
      action(
        "set-fixture-mcp-policy",
        "Set MCP organization policy",
        "Apply read-only enforcement to new and existing authorizations. Lifting it leaves existing grants downgraded.",
        [
          select(
            "policy",
            "MCP policy",
            ["Writable with approval", "Read-only enforcement"],
            state.readOnly ? "Read-only enforcement" : "Writable with approval",
          ),
        ],
        ({ policy }) => {
          state.readOnly = policy === "Read-only enforcement";
          if (state.readOnly)
            for (const grant of Object.values(state.grants))
              if (grant.mode === "Read and write") grant.mode = "Read only";
          return result(
            "Organization policy updated",
            "Read-back confirms the policy and retained personal authorization levels.",
          );
        },
        { roles: admin },
      ),
      action(
        "authorize-fixture-mcp",
        "Authorize simulated agent",
        "Set a personal grant independently from organization policy and member permissions.",
        [
          select(
            "principal",
            "Principal",
            availablePrincipals,
            defaultPrincipal,
          ),
          testScope(ctx),
          select("mode", "Personal grant", grantsFor(state), "Read only"),
        ],
        ({ principal, scope, mode }) => {
          ensure(
            memberCanReach(ctx, principal, scope),
            "Underlying member cannot access this environment.",
            403,
          );
          ensure(
            grantsFor(state).includes(mode),
            "This write grant is denied by organization policy.",
            403,
          );
          state.grants[principal] = { scope, mode, revoked: false };
          return result(
            "Personal authorization updated",
            "Read-back confirms the selected grant independently of the underlying member.",
          );
        },
        { roles: admin },
      ),
      action(
        "revoke-fixture-mcp",
        "Revoke agent authorization",
        "Revoke the selected personal grant. New authorization is required to restore it.",
        [
          select(
            "principal",
            "Principal",
            visibleGrants().map(([principal]) => principal),
          ),
        ],
        ({ principal }) => {
          ensure(
            state.grants[principal] &&
              scoped(ctx, state.grants[principal].scope),
            "No grant exists for this principal.",
            409,
          );
          state.grants[principal].revoked = true;
          return result(
            "Agent authorization revoked",
            "Read-back confirmed the personal grant is revoked.",
          );
        },
        { roles: admin, destructive: true },
      ),
      action(
        "issue-fixture-api-token",
        "Issue scoped token metadata",
        "Review the principal, expiry, permission mode, and environment independently. No token value is generated.",
        [
          select(
            "principal",
            "Principal",
            availablePrincipals,
            defaultPrincipal,
          ),
          testScope(ctx),
          select("mode", "Permission mode", modes.slice(1)),
          expiry(),
        ],
        ({ principal, scope, mode, lifetime }) => {
          ensure(
            state.tokens.length < 24,
            "Token fixture inventory limit reached.",
            409,
          );
          ensure(
            memberCanReach(ctx, principal, scope),
            "Underlying member cannot access this environment.",
            403,
          );
          ensure(
            mode !== "Read and write" ||
              memberCeiling(principal) === "Read and write",
            "Underlying member cannot issue a writable token.",
            403,
          );
          const now = Date.now();
          const record = {
            id: "token-" + state.next++,
            label: "Automation fixture",
            mode,
            principal,
            scope,
            issued: new Date(now).toISOString(),
            expires: new Date(
              now +
                {
                  "1 hour": 3600_000,
                  "24 hours": 86400_000,
                  "7 days": 604800_000,
                }[lifetime],
            ).toISOString(),
          };
          state.tokens.push(record);
          return result(
            "Token metadata issued",
            "Read-back confirmed the principal, permission mode, target and expiry.",
            {
              facts: {
                Token: record.id,
                Principal: principal,
                Scope: scope,
                Mode: mode,
                Expiry: record.expires,
              },
            },
          );
        },
        { roles: admin },
      ),
      action(
        "revoke-fixture-api-token",
        "Revoke token metadata",
        "Remove the selected automation authorization.",
        [select("token", "Token", tokenItems())],
        ({ token }) => {
          const record = visibleTokens().find(({ id }) => id === token);
          ensure(record, "Token outside this organization.", 403);
          record.revoked = true;
          return result(
            "Token revoked",
            "Read-back confirmed this token can no longer authorize requests.",
          );
        },
        {
          roles: admin,
          destructive: true,
          ...(visibleTokens().length
            ? {}
            : { disabled: "Issue fixture token metadata first." }),
        },
      ),
      action(
        "test-fixture-api-mcp",
        "Evaluate access decision",
        "Test a client request and record which authorization layer allowed or denied it.",
        [
          select("protocol", "Client type", ["MCP grant", "API token"]),
          select(
            "principal",
            "Principal",
            availablePrincipals,
            defaultPrincipal,
            {
              when: { key: "protocol", value: "MCP grant" },
            },
          ),
          select("token", "Token", tokenItems(), undefined, {
            when: { key: "protocol", value: "API token" },
          }),
          select("clock", "Fixture time", ["Now", "After expiry"], "Now", {
            when: { key: "protocol", value: "API token" },
          }),
          testScope(ctx),
          select("operation", "Operation", ["Read", "Write"]),
        ],
        ({ protocol, principal, token, clock, scope, operation }) => {
          const client =
            protocol === "MCP grant"
              ? state.grants[principal]
              : visibleTokens().find(({ id }) => id === token);
          const identity = principal ?? client?.principal;
          const time =
            clock === "After expiry" && client
              ? Date.parse(client.expires) + 1
              : Date.now();
          const verdict = decision({
            ctx,
            protocol,
            state,
            client,
            principal: identity,
            scope,
            operation,
            time,
          });
          state.history.unshift({
            protocol,
            principal: identity ?? "Unknown",
            scope,
            operation,
            verdict,
            time: new Date(time).toISOString(),
          });
          state.history.length = Math.min(state.history.length, 50);
          return result("Access decision recorded", verdict, {
            status: "inspected",
            facts: {
              ...facts(ctx),
              Decision: verdict === "Allowed" ? "Allowed" : "Denied",
              Reason: verdict,
              "Underlying member": identity
                ? memberCeiling(identity)
                : "Unknown",
              Authorization: client?.mode ?? "None",
            },
          });
        },
        { roles: admin },
      ),
    ],
  };
}
