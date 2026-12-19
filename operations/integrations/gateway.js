import {
  action,
  admin,
  ensure,
  inspect,
  manage,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import {
  consumers,
  currentAttachment,
  deploymentSettings,
  facts,
  releaseLink,
  settings,
  stageAttachment,
  scoped,
  inUse,
  visibleKeys,
} from "./common.js";

const entitlement = ["Waitlist", "Plan restricted", "Enabled"];
const stewardship = ["admin", "finance"];
const models = [
  {
    label: "Gemini Flash fixture",
    value: "flash",
    tokens: 1200,
    cost: 2,
    latency: 140,
  },
  {
    label: "Gemini Pro fixture",
    value: "pro",
    tokens: 4800,
    cost: 5,
    latency: 390,
  },
];
function gatewayData(ctx) {
  return (settings(ctx).gateway ??= {
    entitlement: "Waitlist",
    credits: 12,
    keys: [],
    attachments: {},
    logs: [],
    next: 0,
    receipts: [],
    autoTopup: false,
  });
}
const balanceLabel = (state) =>
  state.credits === 0 ? "Exhausted" : state.credits <= 3 ? "Low" : "Available";
function fresh(ctx, state) {
  return {
    ...facts(ctx),
    Entitlement: state.entitlement,
    "Organization credits": String(state.credits),
    Balance: balanceLabel(state),
    Refreshed: state.checked ?? "Initial fixture balance",
    "Payment state": state.payment ?? "No purchase attempted",
    "Automatic top-up": state.autoTopup ? "Configured in fixture" : "Off",
  };
}
function logs(ctx, state, entries) {
  return section(
    "Gateway requests",
    entries.map((entry) =>
      row(
        entry.id,
        {
          Model: entry.model,
          Tokens: String(entry.tokens),
          Latency: entry.latency + " ms",
          Credits: String(entry.cost),
        },
        {
          status: String(entry.code),
          details: {
            generated: entry.at,
            cacheTokens: entry.cache,
            endpoint: "Fixture generation endpoint",
            keyIdentity: entry.key,
            attachedEnvironments: entry.key
              ? consumers(ctx, state.attachments, entry.key)
              : "None",
            attribution:
              entry.scope === ctx.scope.id
                ? ctx.scope.environment
                : "Another authorized environment",
          },
        },
      ),
    ),
    { empty: "No gateway requests match this window." },
  );
}
export function gatewayViews(ctx) {
  const state = gatewayData(ctx);
  const env = (deploymentSettings(ctx).gateway ??= { override: "None" });
  const applied = () => currentAttachment(ctx, state.attachments);
  const visible = () => visibleKeys(ctx, state.attachments, state.keys);
  const enabled = () =>
    ensure(
      state.entitlement === "Enabled",
      "Gateway key inventory and requests are unavailable under this entitlement.",
      403,
    );
  const permittedLogs = () =>
    state.logs.filter(
      ({ scope }) =>
        scoped(ctx, scope) && (ctx.role === "admin" || scope === ctx.scope.id),
    );
  const configuration = () => {
    const { active, staged, pending } = applied();
    return {
      ...fresh(ctx, state),
      "Effective key": active?.key ?? "None",
      "Staged key": pending ? (staged?.key ?? "Detach on deployment") : "None",
      "Custom variable conflict": env.override,
      "Injected variable": "MODEL_GATEWAY_KEY",
      "Active consumers": active?.key
        ? consumers(ctx, state.attachments, active.key)
        : "None",
    };
  };
  const current = applied();
  const gateway = {
    id: "model-gateway",
    group: "Integrations",
    title: "Model gateway",
    description:
      "Evaluate entitlement, inspect model usage, and stage environment changes to a shared key identity.",
    facts:
      ctx.role === "viewer"
        ? {
            ...facts(ctx),
            Entitlement: state.entitlement,
            Balance: balanceLabel(state),
          }
        : configuration(),
    sections: [
      section(
        "Organization gateway keys",
        ctx.role === "viewer"
          ? []
          : visible().map((key) =>
              row(
                key.id,
                {
                  Key: key.id,
                  Consumers: consumers(ctx, state.attachments, key.id),
                  Provider: "Model gateway fixture",
                },
                { status: key.revoked ? "Revoked" : "Active" },
              ),
            ),
        { empty: "No visible fixture keys." },
      ),
      logs(
        ctx,
        state,
        ctx.role === "viewer" ? [] : permittedLogs().slice(0, 5),
      ),
    ],
    links: [releaseLink],
    actions: [
      action(
        "set-fixture-gateway-entitlement",
        "Set gateway eligibility fixture",
        "Test waitlisted, plan-restricted and enabled organization behavior.",
        [
          select(
            "entitlement",
            "Organization entitlement",
            entitlement,
            state.entitlement,
          ),
        ],
        ({ entitlement }) => {
          state.entitlement = entitlement;
          return result(
            "Gateway entitlement recorded",
            "Read-back confirmed the fixture plan state.",
          );
        },
        { roles: admin },
      ),
      action(
        "stage-fixture-gateway-key",
        "Stage gateway key attachment or rotation",
        "Stage a new or shared key identity without exposing key material or changing the active revision.",
        [
          select("key", "Gateway key", [
            { value: "new", label: "New fixture key identity" },
            ...visible()
              .filter(({ revoked }) => !revoked)
              .map(({ id }) => ({
                value: id,
                label: id + " · " + consumers(ctx, state.attachments, id),
              })),
          ]),
        ],
        ({ key }) => {
          enabled();
          if (key === "new") {
            ensure(
              state.keys.length < 30,
              "Gateway fixture key inventory limit reached.",
              409,
            );
            key = "gateway-key-" + ++state.next;
            state.keys.push({ id: key, scope: ctx.scope.id, revoked: false });
          }
          ensure(
            visible().some(({ id, revoked }) => id === key && !revoked),
            "Gateway key outside the allowed environment scope or revoked.",
            403,
          );
          stageAttachment(ctx, state.attachments, "Model gateway", { key });
          return result(
            "Gateway key staged",
            "The active key remains in use until the next deployment applies the attachment.",
            {
              status: "pending",
              facts: configuration(),
              links: [releaseLink],
            },
          );
        },
        {
          roles: manage,
          preview: ({ key }) => ({
            target: ctx.scope.resource,
            changes: {
              "Currently serving": current.active?.key ?? "None",
              "Proposed key": key,
              "Other consumers": consumers(ctx, state.attachments, key),
            },
            warnings:
              env.override !== "None"
                ? [
                    "Deployment replaces the manually configured MODEL_GATEWAY_KEY fixture variable.",
                  ]
                : [],
          }),
        },
      ),
      action(
        "stage-fixture-gateway-detach",
        "Stage gateway detach",
        "Remove the environment's gateway attachment after deployment without revoking the shared key.",
        [],
        () => {
          enabled();
          ensure(
            current.active || current.pending,
            "No gateway attachment exists.",
            409,
          );
          stageAttachment(ctx, state.attachments, "Model gateway", null);
          return result(
            "Gateway detach staged",
            "Other consumers retain their key identity.",
            { status: "pending", facts: configuration(), links: [releaseLink] },
          );
        },
        { roles: manage, destructive: true },
      ),
      action(
        "revoke-fixture-gateway-key",
        "Revoke unused gateway key",
        "Revoke the selected key after all environments have detached it.",
        [
          select(
            "key",
            "Gateway key",
            visible()
              .filter(({ revoked }) => !revoked)
              .map(({ id }) => id),
          ),
        ],
        ({ key }) => {
          enabled();
          const record = visible().find(({ id }) => id === key);
          ensure(record, "Gateway key not in this organization.", 403);
          ensure(
            !inUse(state.attachments, key),
            "Detach this key from every consumer before revoking it.",
            409,
          );
          record.revoked = true;
          return result(
            "Gateway key revoked",
            "Read-back confirmed the retired key identity cannot be used.",
          );
        },
        {
          roles: admin,
          destructive: true,
          ...(state.keys.some(({ revoked }) => !revoked)
            ? {}
            : { disabled: "No gateway key to revoke." }),
        },
      ),
      action(
        "set-fixture-gateway-conflict",
        "Set manual variable conflict fixture",
        "Model the variable name collision before staging a key replacement.",
        [
          select(
            "override",
            "Manual variable state",
            ["None", "Manually configured"],
            env.override,
          ),
        ],
        ({ override }) => {
          env.override = override;
          return result(
            "Variable conflict fixture set",
            "Review an attachment to see the existing variable and replacement behavior.",
          );
        },
        { roles: admin },
      ),
      action(
        "execute-fixture-gateway-request",
        "Simulate model request",
        "Record tokens, cache use, response code and credits for one request made by this deployment's key.",
        [
          select("model", "Model", models),
          select("cache", "Cache fixture", ["Uncached", "Cache hit"]),
        ],
        ({ model, cache }) => {
          enabled();
          const active = applied().active;
          ensure(
            active && ctx.scope.deployed,
            "Deploy a gateway attachment first.",
            409,
          );
          const key = state.keys.find(({ id }) => id === active.key);
          ensure(key && !key.revoked, "The serving key is unavailable.", 403);
          const fixture = models.find(({ value }) => value === model);
          const charge =
            cache === "Cache hit"
              ? Math.max(1, fixture.cost - 1)
              : fixture.cost;
          const depleted = charge > state.credits;
          if (!depleted) state.credits -= charge;
          const entry = {
            id: "gateway-request-" + ++state.next,
            scope: ctx.scope.id,
            key: key.id,
            model: fixture.label,
            tokens: depleted ? 0 : fixture.tokens,
            cache: depleted || cache === "Uncached" ? 0 : fixture.tokens / 2,
            cost: depleted ? 0 : charge,
            latency: depleted ? 21 : fixture.latency,
            code: depleted ? 402 : 200,
            at: new Date().toISOString(),
          };
          state.logs.unshift(entry);
          state.logs.length = Math.min(state.logs.length, 60);
          state.checked = entry.at;
          return result(
            "Gateway request recorded",
            depleted
              ? "Organization credits cannot cover this request. The fixture returned 402 without running the model."
              : "Read-back confirmed the fixture request and its credit usage.",
            {
              status: depleted ? "pending" : "verified",
              facts: {
                ...configuration(),
                Request: entry.id,
                Response: String(entry.code),
              },
              sections: [logs(ctx, state, [entry])],
            },
          );
        },
        { roles: manage },
      ),
      action(
        "inspect-fixture-gateway-usage",
        "Filter gateway usage",
        "Inspect scoped request, token and credit totals under the selected window and refresh state.",
        [
          select("window", "Time window", [
            "15 minutes",
            "60 minutes",
            "24 hours",
          ]),
          select("refresh", "Usage source", [
            "Ready",
            "Pending",
            "Unavailable",
          ]),
        ],
        ({ window, refresh }) => {
          enabled();
          const entries =
            refresh === "Ready"
              ? permittedLogs().filter(
                  (entry) =>
                    Date.now() - Date.parse(entry.at) <=
                    (window === "24 hours"
                      ? 1440
                      : Number(window.split(" ")[0])) *
                      60_000,
                )
              : [];
          return inspect(
            "Gateway usage",
            refresh === "Ready"
              ? "Recorded fixture request totals scoped to this role."
              : "Usage figures are not ready; do not interpret the empty table as zero spend.",
            {
              facts: {
                ...fresh(ctx, state),
                Window: window,
                Usage: refresh,
                Requests:
                  refresh === "Ready" ? String(entries.length) : "Unknown",
                Tokens:
                  refresh === "Ready"
                    ? String(
                        entries.reduce(
                          (total, entry) => total + entry.tokens,
                          0,
                        ),
                      )
                    : "Unknown",
                Cost:
                  refresh === "Ready"
                    ? String(
                        entries.reduce((total, entry) => total + entry.cost, 0),
                      ) + " fixture credits"
                    : "Unknown",
              },
              sections: [logs(ctx, state, entries)],
            },
          );
        },
        { roles: manage, readOnly: true },
      ),
    ],
  };
  const billing = {
    id: "gateway-credit-stewardship",
    group: "Integrations",
    title: "Gateway credits",
    roles: stewardship,
    description:
      "Review the organization balance and separate payment authorization from gateway request permissions.",
    facts: fresh(ctx, state),
    sections: [
      section(
        "Fixture credit receipts",
        state.receipts.map((entry) =>
          row(entry.id, {
            Receipt: entry.id,
            Credits: String(entry.credits),
            Status: entry.payment,
            Owner: entry.role,
          }),
        ),
        { empty: "No fixture top-up attempted." },
      ),
    ],
    actions: [
      action(
        "top-up-fixture-gateway",
        "Simulate credit top-up",
        "Record a fixture payment receipt and restore credit availability on verified settlement.",
        [
          select("amount", "Fixture credits", ["3", "12", "24"]),
          select("payment", "Fixture payment response", [
            "Settled",
            "Pending",
            "Payment failed",
          ]),
        ],
        ({ amount, payment }) => {
          enabled();
          if (payment === "Settled") state.credits += Number(amount);
          state.payment = payment;
          state.checked = new Date().toISOString();
          state.receipts.unshift({
            id: "credit-receipt-" + ++state.next,
            credits: Number(amount),
            payment,
            role: ctx.role,
          });
          state.receipts.length = Math.min(30, state.receipts.length);
          return result(
            "Credit receipt recorded",
            payment === "Settled"
              ? "The organization balance was verified after fixture settlement."
              : "The organization balance remains unchanged until settlement.",
            {
              status: payment === "Settled" ? "verified" : "pending",
              facts: fresh(ctx, state),
            },
          );
        },
        { roles: stewardship },
      ),
      action(
        "set-fixture-gateway-auto-topup",
        "Set automatic top-up fixture",
        "Record whether an approved fixture credit policy is enabled. This does not trigger payment.",
        [
          select(
            "policy",
            "Automatic top-up",
            ["Disabled", "Enabled"],
            state.autoTopup ? "Enabled" : "Disabled",
          ),
        ],
        ({ policy }) => {
          enabled();
          state.autoTopup = policy === "Enabled";
          return result(
            "Fixture top-up policy recorded",
            "Read-back confirmed the payment policy without moving credits.",
            { facts: fresh(ctx, state) },
          );
        },
        { roles: stewardship },
      ),
    ],
  };
  return [gateway, billing];
}
