import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  option,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
const mutate = (id, title, description, fields, run, extra) =>
  action(id, title, description, fields, run, { roles: admin, ...extra });
function find(g, key) {
  const secret = g.secrets.find((s) => s.key === key);
  ensure(secret, "Select an existing secret.", 409);
  return secret;
}
function reconcile(ctx, binding) {
  const state = ctx.settingsFor(binding.id);
  if (binding.marker && state.applied.includes(binding.marker)) {
    binding.active = binding.next;
    delete binding.marker;
    delete binding.next;
  }
  return state;
}
function stage(ctx, secret, binding, version) {
  const state = reconcile(ctx, binding);
  if (binding.marker) {
    const pos = state.pending.indexOf(binding.marker);
    if (pos >= 0) state.pending.splice(pos, 1);
  }
  binding.next = version;
  binding.sequence++;
  binding.marker =
    "Secret " +
    secret.key +
    " · " +
    (version ? "v" + version : "remove") +
    " · change " +
    binding.sequence;
  state.pending.push(binding.marker);
}
// Release snapshots contain only reference metadata and use the selected project and scope.
export function captureSecretReferences(ctx) {
  const entries = (ctx.org.governance?.secrets ?? []).flatMap((secret) => {
    const binding = secret.bindings.find(({ id }) => id === ctx.scope.id);
    if (!binding) return [];
    const version = binding.marker ? binding.next : binding.active;
    return Number.isSafeInteger(version) && version > 0
      ? [[secret.key, version]]
      : [];
  });
  return Object.fromEntries(entries);
}

export function hasActiveSecretReferences(ctx) {
  return (ctx.org.governance?.secrets ?? []).some((secret) =>
    secret.bindings.some((binding) =>
      binding.id === ctx.scope.id && binding.active > 0,
    ),
  );
}

export function applySecretReferences(ctx, captured, markers = []) {
  if (!captured) return;
  const applied = new Set(markers);
  for (const secret of ctx.org.governance?.secrets ?? []) {
    const binding = secret.bindings.find(({ id }) => id === ctx.scope.id);
    if (!binding) continue;
    binding.active = Object.hasOwn(captured, secret.key)
      ? captured[secret.key]
      : null;
    if (applied.has(binding.marker)) {
      delete binding.marker;
      delete binding.next;
    }
  }
}

function secrets(ctx, g) {
  const { scope: s, scopes } = ctx;
  // Secret Manager supplies the value out of band. No secret field, even on the preview wire.
  const permitted = new Map(scopes.map((x) => [x.id, x]));
  const pick = select(
    "key",
    "Secret reference",
    g.secrets.map((x) => x.key),
  );
  const noKeys = g.secrets.length
    ? undefined
    : "Create a secret reference first.";
  const liveBindings = (secret) =>
    secret.bindings.filter(
      (b) => permitted.has(b.id) && (b.active !== null || b.marker),
    );
  for (const secret of g.secrets)
    for (const b of liveBindings(secret)) reconcile(ctx, b);
  const consumers = (secret) =>
    liveBindings(secret).map((b) => {
      const x = permitted.get(b.id);
      return {
        id: b.id,
        app: x.app,
        environment: x.environment,
        active: b.active,
        pending: b.marker
          ? b.next === null
            ? "Unlink"
            : "v" + b.next
          : "None",
        revision: x.revision,
      };
    });
  return {
    id: "shared-secrets",
    group: "Access",
    title: "Shared secrets",
    roles: admin,
    description:
      "Use version references only. Values stay in the secret provider. A binding becomes active after a successful deployment in its target environment.",
    facts: {
      Project: s.project,
      "Current target": s.app + " · " + s.environment,
      Replication: "No implicit inheritance",
      Previews: "Require an explicit binding",
    },
    sections: [
      section(
        "References",
        g.secrets.map((secret) =>
          row(
            secret.key,
            {
              Name: secret.key,
              Version: "v" + secret.version,
              Purpose: secret.note || "Unspecified",
              Consumers: String(liveBindings(secret).length),
            },
            {
              details: {
                key: secret.key,
                version: secret.version,
                bindings: consumers(secret),
              },
              links: [
                launch("Choose environment", "secret-link", {
                  key: secret.key,
                }),
                launch("Rotate", "secret-rotate", { key: secret.key }),
              ],
            },
          ),
        ),
        { empty: "No shared references." },
      ),
      section(
        "Current environment",
        g.secrets.flatMap((secret) =>
          consumers(secret)
            .filter((b) => b.id === s.id)
            .map((b) =>
              row(
                secret.key,
                {
                  Reference: secret.key,
                  Active: b.active ? "v" + b.active : "None",
                  Pending: b.pending,
                  Revision: b.revision,
                },
                {
                  links: [
                    go("Review deployment", "deployments"),
                    launch("Unlink", "secret-unlink", { key: secret.key }),
                  ],
                },
              ),
            ),
        ),
        { empty: "Nothing is linked here." },
      ),
    ],
    actions: [
      mutate(
        "secret-create",
        "New reference",
        "Register a disposable version created outside Iris. Never paste a value into a key.",
        [
          text("key", "Environment key", "APP_SIGNING_KEY"),
          select("note", "Purpose", [
            "Application signing",
            "Service connection",
            "Webhook verification",
            "Unspecified",
          ]),
        ],
        (v) => {
          ensure(
            /^[A-Z][A-Z0-9_]{2,47}$/.test(v.key),
            "Use 3–48 uppercase letters, digits and underscores.",
          );
          ensure(
            !g.secrets.some((x) => x.key === v.key),
            "This key already exists.",
            409,
          );
          g.secrets.push({
            key: v.key,
            version: 1,
            note: v.note,
            bindings: [],
          });
          return result(
            "Reference created",
            "No runtime consumes v1. Choose an environment to stage a binding.",
          );
        },
      ),
      mutate(
        "secret-link",
        "Link environment",
        "Use the current version on the next deployment of a specific environment.",
        [
          pick,
          select(
            "target",
            "Target environment",
            scopes.map((x) => option(x.id, x.app + " · " + x.environment)),
            s.id,
          ),
        ],
        (v) => {
          const secret = find(g, v.key);
          ensure(
            permitted.has(v.target),
            "Select a permitted environment.",
            403,
          );
          let b = secret.bindings.find((b) => b.id === v.target);
          ensure(
            !b || (!b.active && !b.marker),
            "That environment already has a binding for this key.",
            409,
          );
          if (!b) {
            b = { id: v.target, sequence: 0, active: null };
            secret.bindings.push(b);
          }
          stage(ctx, secret, b, secret.version);
          return result(
            "Reference staged",
            "Deploy the target and recheck its active version.",
            {
              status: "pending",
              links: [go("Review target", "deployments", v.target)],
            },
          );
        },
        {
          disabled: noKeys,
          preview: (v) => ({
            target: permitted.get(v.target).resource,
            changes: {
              Version: "v" + find(g, v.key).version,
              Activation: "Next successful deployment",
            },
          }),
        },
      ),
      mutate(
        "secret-rotate",
        "Rotate reference",
        "Stage the next version for every linked consumer. Each environment deploys separately.",
        [pick],
        (v) => {
          const secret = find(g, v.key);
          const linked = liveBindings(secret).filter((b) => b.next !== null);
          secret.version++;
          for (const b of linked) stage(ctx, secret, b, secret.version);
          return result(
            "Reference rotated",
            "v" +
              secret.version +
              " prepared for " +
              linked.length +
              " environments.",
            { status: linked.length ? "pending" : "verified" },
          );
        },
        {
          disabled: noKeys,
          preview: (v) => {
            const x = find(g, v.key);
            return {
              target: s.project + " / " + x.key,
              changes: {
                "New version": "v" + (x.version + 1),
                Consumers: consumers(x).filter((b) => b.pending !== "Unlink"),
              },
            };
          },
        },
      ),
      mutate(
        "secret-unlink",
        "Unlink from this environment",
        "Remove only the current environment’s binding on its next deployment.",
        [pick],
        (v) => {
          const secret = find(g, v.key);
          const b = liveBindings(secret).find((b) => b.id === s.id);
          ensure(b && b.next !== null, "No matching binding to unlink.", 409);
          stage(ctx, secret, b, null);
          return result(
            "Removal staged",
            "The active reference remains valid until deployment.",
            {
              status: "pending",
              links: [go("Review deployment", "deployments")],
            },
          );
        },
        { rowOnly: true, destructive: true, disabled: noKeys },
      ),
    ],
  };
}
export function security(ctx, g) {
  if (ctx.role !== "admin") return [];
  const { scope: s } = ctx;
  const local = (ctx.state.governance ??= {
    gate: "Identity required",
    dependency: "",
    binding: "",
  });
  const principal = "runtime-" + s.id + "@" + s.project + ".iam.example.test";
  const prod = s.environment === "Production";
  const unavailable = prod
    ? "This exercise is limited to non-production services."
    : undefined;
  const gate = {
    id: "workload-access",
    title: "Workload access",
    group: "Access",
    roles: admin,
    description:
      "Protect a non-production URL independently from the workload identity used to reach private services.",
    facts: {
      Service: s.resource,
      "URL policy": prod ? "Production policy managed separately" : local.gate,
      "Service identity": principal,
      Dependency: local.dependency || "Unbound",
      Permission: local.binding || "None",
    },
    sections: [
      section("Trust boundary", [
        row(
          s.id,
          { Project: s.project, Region: s.region, Environment: s.environment },
          {
            details: {
              trust: {
                audience: s.resource,
                subject: principal,
                project: s.project,
              },
              access: local.binding || "None",
            },
          },
        ),
      ]),
    ],
    actions: [
      mutate(
        "set-private-gate",
        "URL policy",
        "Keep the health check path separate from browser access.",
        [
          select(
            "gate",
            "Policy",
            ["Identity required", "Public demo"],
            local.gate,
          ),
        ],
        (v) => {
          ensure(
            !prod,
            "This policy is limited to preview and development.",
            403,
          );
          local.gate = v.gate;
          return result(
            "URL policy updated",
            "Exercise an authorized member, anonymous user and health check separately.",
          );
        },
        {
          disabled: unavailable,
          preview: (v) => ({
            warnings:
              v.gate === "Public demo"
                ? ["Anonymous clients can read the demo application."]
                : [],
          }),
        },
      ),
      mutate(
        "test-private-gate",
        "Check URL access",
        "Test role admission and probe scope.",
        [
          select("principal", "Caller", [
            "Member",
            "Anonymous",
            "Health probe",
            "Other project",
          ]),
          select("path", "Path", ["Health", "Application"]),
        ],
        (v) => {
          ensure(!prod, "The production policy is not simulated.", 403);
          const allowed =
            v.principal === "Health probe"
              ? v.path === "Health"
              : local.gate === "Public demo" || v.principal === "Member";
          return inspect("URL access checked", v.principal + " · " + v.path, {
            facts: {
              Access: allowed ? "Allowed" : "Denied",
              Policy: local.gate,
            },
          });
        },
        { disabled: unavailable, readOnly: true },
      ),
      mutate(
        "bind-runtime-identity",
        "Bind service identity",
        "Associate the exact runtime subject and audience with a dependency. No keys are issued.",
        [
          select("dependency", "Dependency", [
            "Document bucket",
            "Application database",
            "Signing reference",
            "Unbind",
          ]),
          select("approval", "Owning team approval", ["Approved", "Missing"]),
        ],
        (v) => {
          ensure(
            v.approval === "Approved",
            "The dependency owner must approve this trust.",
            403,
          );
          local.binding = {
            "Document bucket": "Read objects",
            "Application database": "Connect only",
            "Signing reference": "Read bound version",
            Unbind: "",
          }[v.dependency];
          local.dependency = local.binding ? v.dependency : "";
          return result(
            local.binding
              ? "Service identity bound"
              : "Service identity unbound",
            principal + " · " + (local.binding || "No access"),
          );
        },
        {
          preview: () => ({
            target: principal,
            changes: {
              Audience: s.resource,
              "Current access": local.binding || "None",
            },
          }),
        },
      ),
      mutate(
        "probe-runtime-identity",
        "Check workload access",
        "Verify the scope, caller and requested permission.",
        [
          select("subject", "Identity", [
            "This environment",
            "Other environment",
            "Other project",
            "Wrong audience",
          ]),
          select("request", "Permission", ["Bound read", "Write", "Admin"]),
        ],
        (v) => {
          const allowed =
            Boolean(local.binding) &&
            v.subject === "This environment" &&
            v.request === "Bound read";
          return inspect(
            "Runtime access checked",
            allowed
              ? "The exact trust tuple permits this operation."
              : "No matching trust and permission.",
            {
              facts: {
                Access: allowed ? "Allowed" : "Denied",
                Subject: principal,
                Scope: s.resource,
                Permission: local.binding || "None",
              },
            },
          );
        },
        { readOnly: true },
      ),
    ],
  };
  return [secrets(ctx, g), gate];
}
