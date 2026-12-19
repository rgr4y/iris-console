// Check the catalog projected by the real server. No cloud credentials, network or test sessions.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createLab } from "../server/lab/engine.js";
import { roleOptions } from "../server/lab/sample.js";
import { modules } from "../server/lab/catalog.js";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const manifest = JSON.parse(read("scripts/stories.json"));
const expected = new Map(
  manifest.map(([id, domain, name]) => [id, { domain, name }]),
);
assert.equal(
  expected.size,
  manifest.length,
  "Every source story must have one unique ID",
);
for (let i = 1; i <= 152; i++)
  assert(
    expected.has("AUD-" + String(i).padStart(3, "0")),
    "Missing original story " + i,
  );
const clean = (s) =>
  String(s)
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ")
    .replaceAll("; ", ". ")
    .trim();
const domains = readdirSync(new URL("../operations/", import.meta.url), {
  withFileTypes: true,
})
  .filter((f) => f.isDirectory())
  .map((f) => f.name)
  .sort();
assert.equal(
  domains.length,
  modules.length,
  "Catalog and domain folders differ",
);
const linksOf = (v) => [
  ...(v.links || []),
  ...v.sections.flatMap((section) =>
    section.rows.flatMap((row) => row.links || []),
  ),
];
const labURL = (path) => new URL("http://fixture.invalid/api/lab" + path);
const exercise = process.argv.includes("--exercise");
// Some meaningful controls start empty or require a previous action. Do not
// let an unexpected rejection, missing target or generic error pass a dry run.
const guardCodes = {
  400: new Set([
    "bucket-key",
    "db-upgrade",
    "db-user",
    "detach-host",
    "register-domain",
    "remove-fixture-provisioning",
    "revoke-fixture-mcp",
    "runtime-capacity-create",
    "runtime-command-delete",
    "runtime-queue-create",
    "runtime-queue-job-delete",
    "runtime-queue-purge",
    "runtime-worker-add-process",
    "runtime-worker-create",
    "zone-retire",
  ]),
  403: new Set([
    "execute-fixture-gateway-request",
    "inspect-fixture-gateway-usage",
    "set-fixture-gateway-auto-topup",
    "stage-fixture-gateway-detach",
    "stage-fixture-gateway-key",
    "top-up-fixture-gateway",
    "zone-dedicated",
    "pilot-approve",
    "pilot-smoke",
    "pilot-start",
  ]),
  409: new Set([
    "accept-promotion",
    "advance-cutover",
    "advance-deployment",
    "authorize-fixture-source-user",
    "dependency-stage",
    "move-host",
    "pilot-approve",
    "pilot-smoke",
    "pilot-start",
    "pilot-undo",
    "plan-cutover",
    "private-probe",
    "promotion-smoke",
    "push-deployment",
    "reconcile-deployment",
    "register-fixture-sender-domain",
    "review-fixture-provisioning",
    "rollback-traffic",
    "test-fixture-email-delivery",
    "unmerge-issues",
    "verify-fixture-drain",
    "zone-observe",
    "zone-preflight",
  ]),
};
const projected = new Map(),
  routes = new Set(),
  outcomes = {};
const covers = new Map(),
  catalog = new Set();
const nonempty = (value, message) =>
  assert(typeof value === "string" && value.trim(), message);
const note = (key) => {
  outcomes[key] = (outcomes[key] || 0) + 1;
};
for (const domain of domains) {
  const mod = await import("../operations/" + domain + "/index.js");
  assert(modules.includes(mod.views), "Unregistered domain " + domain);
  assert(!catalog.has(mod.views), "Duplicate domain registration " + domain);
  catalog.add(mod.views);
  const stories = JSON.parse(read("operations/" + domain + "/coverage.json"));
  for (const [id, entry] of Object.entries(stories)) {
    assert.equal(
      expected.get(id)?.domain,
      domain,
      id + " filed under wrong domain",
    );
    assert(!covers.has(id), "Repeated coverage " + id);
    nonempty(entry.view, id + " needs a destination");
    nonempty(entry.check, id + " needs a procedure");
    assert.equal(
      typeof entry.remaining,
      "string",
      id + " needs a provider note or an empty string",
    );
    covers.set(id, entry);
  }
}
assert.equal(covers.size, manifest.length, "Missing story exercises");
for (const { value: role } of roleOptions) {
  const lab = createLab();
  const scopes = lab("GET", labURL("?role=" + role)).scopes;
  for (const { id: scope } of scopes) {
    const route = labURL("?role=" + role + "&scope=" + scope);
    const snapshot = lab("GET", route);
    const data = JSON.stringify(snapshot, (_, v) => {
      assert(
        !["function", "symbol", "bigint"].includes(typeof v),
        "Unsafe browser projection",
      );
      return v;
    });
    const views = JSON.parse(data).views;
    const ids = new Set(views.map((v) => v.id)),
      allActions = views.flatMap((v) => v.actions),
      ops = new Map(allActions.map((a) => [a.id, a]));
    assert.equal(ids.size, views.length, "Duplicate view");
    assert.equal(ops.size, allActions.length, "Duplicate operation");
    const links = views.flatMap(linksOf);
    for (const link of links) {
      nonempty(link.label, "Missing link label");
      assert.equal(
        [link.href, link.view || link.action].filter(Boolean).length,
        1,
        "Ambiguous link " + link.label,
      );
      if (link.href)
        assert(
          [
            "https://cloud.google.com/run/pricing",
            "https://cloud.google.com/products/calculator",
            "https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps",
          ].includes(link.href),
        );
      if (link.scope)
        assert(
          scopes.some(
            (s) => s.id === link.scope && s.project === snapshot.scope.project,
          ),
          "Link outside project " + link.label,
        );
      if (link.view)
        assert(ids.has(link.view), "Unknown destination " + link.view);
      if (link.action) {
        const op = ops.get(link.action);
        assert(op, "Unknown operation " + link.action);
        if (link.view)
          assert(
            views
              .find((v) => v.id === link.view)
              ?.actions.some((a) => a.id === link.action),
            "Action outside requested destination " + link.action,
          );
        for (const [k, value] of Object.entries(link.values || {})) {
          const field = op.fields.find((f) => f.key === k);
          assert(field, "Unknown prefill " + link.action + "." + k);
          if (field.kind === "select")
            assert(
              field.options.some((o) => o.value === value),
              "Invalid prefill " + link.action + "." + k,
            );
        }
      }
    }
    for (const v of views) {
      nonempty(v.title, v.id + " needs a title");
      nonempty(v.group, v.id + " needs a group");
      const info = projected.get(v.id) ?? {
        title: v.title,
        group: v.group,
        roles: new Set(),
      };
      info.roles.add(role);
      projected.set(v.id, info);
      for (const section of v.sections) {
        assert.equal(
          section.rows.length,
          new Set(section.rows.map((r) => r.id)).size,
          v.id + " has repeated row IDs under " + section.title,
        );
        for (const row of section.rows)
          for (const val of Object.values(row.cells))
            assert.equal(
              typeof val,
              "string",
              v.id + " includes a raw field outside a detail panel",
            );
      }
      for (const op of v.actions) {
        nonempty(op.label, op.id + " needs an action name");
        assert(
          !("run" in op) && !("roles" in op) && !("preview" in op),
          "Server-only field in response",
        );
        routes.add(op.id);
        const fields = new Map(op.fields.map((f) => [f.key, f]));
        assert.equal(
          fields.size,
          op.fields.length,
          op.id + " has duplicate fields",
        );
        for (const f of op.fields) {
          nonempty(f.label, op.id + " missing label");
          if (f.when)
            assert(
              fields.has(f.when.key),
              op.id + " invalid conditional field " + f.key,
            );
          if (f.kind === "select" && f.value)
            assert(
              f.options.some((o) => o.value === f.value),
              op.id + " unknown select value " + f.key,
            );
        }
        if (!exercise || op.disabled) continue;
        const preset = op.rowOnly
          ? links.find((l) => l.action === op.id)
          : undefined;
        if (op.rowOnly && !preset) continue;
        // New isolated fixture per operation. Swapping roles or reusing a version cannot affect another.
        const run = createLab();
        const original = run("GET", route);
        const action = original.views
          .flatMap((view) => view.actions)
          .find((a) => a.id === op.id);
        const inputs = Object.fromEntries(
          action.fields.map((f) => [f.key, preset?.values?.[f.key] ?? f.value]),
        );
        for (const f of action.fields)
          if (f.when && inputs[f.when.key] !== f.when.value)
            delete inputs[f.key];
        let result;
        try {
          const version = String(original.version);
          const draft = run(
            "POST",
            labURL("/review"),
            { role, scope, action: op.id, values: inputs },
            version,
          );
          result = run(
            "POST",
            labURL("/apply"),
            { role, scope, id: draft.id },
            version,
          );
        } catch (error) {
          // Defaults can intentionally lack a typed name, confirm text, entitlement or prerequisite.
          assert(
            guardCodes[error.code]?.has(op.id),
            op.id + " raised " + error.message,
          );
          nonempty(error.message, op.id + " lacks an error explanation");
          note("guarded");
        }
        const after = run("GET", route);
        const committed =
          result &&
          !op.readOnly &&
          !["failed", "unknown"].includes(result.status);
        assert.equal(
          after.version,
          original.version + (committed ? 1 : 0),
          op.id + " version boundary",
        );
        if (result) {
          nonempty(result.detail, op.id + " missing outcome");
          if (result.status === "failed") {
            assert.equal(op.id, "probe-fixture-integration");
            assert.equal(result.title, "Fixture provider disconnected");
            note("expectedDisconnect");
          } else {
            assert(
              ["inspected", "verified", "pending"].includes(result.status),
              op.id + " unexpected result " + result.status,
            );
            note(result.status);
          }
        }
      }
    }
    console.log(
      role +
        " / " +
        scope +
        " · " +
        views.length +
        " destinations · " +
        ops.size +
        " operations",
    );
  }
}
console.log(
  covers.size +
    " stories · " +
    projected.size +
    " destinations · " +
    routes.size +
    " distinct operations",
);
if (exercise) console.log("Isolated dry runs", outcomes);
const roleLabels = new Map(
  roleOptions.map(({ value, label }) => [value, label]),
);
const doc = [
  "# Operations sandbox acceptance guide",
  "",
  "Open the isolated sandbox after signing in. Choose an explicit training role, project and environment. Use ⌘ K or Ctrl K to find a destination. The view column shows its menu title.",
  "",
  `${covers.size} source stories cover ${projected.size} destinations and ${routes.size} distinct operations in the starting catalog. The role column shows who can open the view. Individual actions may require a narrower grant, a prerequisite or another environment.`,
  "",
  "Each row describes a check against a disposable fixture. The last column records any separate provider or device checks. A reviewed sandbox workflow does not authorize a production change.",
  "",
  "Run `pnpm stories:check` to validate the catalog and `pnpm stories:exercise` to run default actions in independent fixtures. The latter includes intentional validation failures and missing prerequisites.",
  "",
];
for (const domain of [...new Set(manifest.map((x) => x[1]))]) {
  const subset = manifest.filter((x) => x[1] === domain);
  doc.push(
    "## " +
      domain[0].toUpperCase() +
      domain.slice(1) +
      " (" +
      subset.length +
      ")",
    "",
    "| Story | View | Visible to | Sandbox check | Further verification |",
    "|---|---|---|---|---|",
  );
  for (const [id, _, name] of subset) {
    const o = covers.get(id),
      view = projected.get(o.view);
    assert(view, id + " points to an unreachable view " + o.view);
    doc.push(
      "| " +
        id +
        " · " +
        clean(name) +
        " | " +
        clean(view.title) +
        " | " +
        [...view.roles].map((role) => roleLabels.get(role)).join(", ") +
        " | " +
        clean(o.check) +
        " | " +
        (clean(o.remaining) || "Owner review") +
        " |",
    );
  }
  doc.push("");
}
const guide = doc.join("\n");
if (process.argv.includes("--write"))
  writeFileSync(new URL("../docs/acceptance.md", import.meta.url), guide);
else
  assert(
    read("docs/acceptance.md") === guide,
    "Acceptance guide is stale. Run pnpm stories:docs and review it.",
  );
