import {
  canRun,
  canSee,
  memberView,
  memberOptions,
  resolveMember,
} from "../../operations/governance/permissions.js";
import { stack } from "./stack.js";
import { pruneRetiredIntegrationMetadata } from "./retirement.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ensure, manage, readers, validate, now } from "./kit.js";
import { authorized, context, roleOptions, world } from "./sample.js";
import { modules } from "./catalog.js";

import { reconcileAttachments } from "../../operations/integrations/common.js";
const allowedDocs = new Set([
  "https://cloud.google.com/run/pricing",
  "https://cloud.google.com/products/calculator",
  "https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps",
]);
const exact = (data, keys) =>
  ensure(
    Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)),
    "Check request fields.",
  );
const conflict = "This review is no longer current. Refresh and review again.";
function catalog(ctx) {
  const views = modules
    .flatMap((load) => load(ctx))
    .filter(
      (v) => (v.roles ?? readers).includes(ctx.role) && canSee(ctx.member, v),
    )
    .map((v) => memberView(ctx.member, v));
  const destinations = new Set(views.map((v) => v.id));
  ensure(destinations.size === views.length, "Duplicate destination", 500);
  const operations = new Map();
  const actionViews = new Map();
  for (const view of views) {
    view.actions = (view.actions || []).filter(
      (a) => (a.roles ?? manage).includes(ctx.role) && canRun(ctx.member, a),
    );
    for (const op of view.actions) {
      ensure(!operations.has(op.id), "Duplicate action", 500);
      operations.set(op.id, op);
      actionViews.set(op.id, view.id);
    }
  }
  // Links are suggestions, never a source of authority. Rebuild these on every request.
  const links = (rows = []) =>
    rows.filter(
      (l) =>
        (!l.scope || ctx.scopes.some((s) => s.id === l.scope)) &&
        (l.href
          ? allowedDocs.has(l.href) && !l.action && !l.view && !l.scope
          : l.action
            ? operations.has(l.action) &&
              (!l.view || actionViews.get(l.action) === l.view)
            : destinations.has(l.view)),
    );
  const project = (source) => ({
    ...source,
    links: links(source.links),
    sections: (source.sections || []).map((s) => ({
      ...s,
      rows: s.rows.map((r) => ({ ...r, links: links(r.links) })),
    })),
  });
  return {
    operations,
    project,
    render: () =>
      views.map(({ roles, actions, ...view }) =>
        project({
          ...view,
          actions: actions.map(({ roles, run, preview, ...fields }) => fields),
        }),
      ),
  };
}
const safeScope = (s, m) => (m && !m.previews ? { ...s, previews: 0 } : s);
function overview(db, role) {
  const scopes = authorized(db, role);
  const member = role.startsWith("member-") ? resolveMember(db, role) : null;
  return {
    roles: [...roleOptions, ...memberOptions(db, role)],
    role,
    version: db.version,
    scopes: scopes.map((s) => safeScope(s, member)),
  };
}
function selection(db, role, scope) {
  const ctx = context(db, role, scope);
  const definitions = catalog(ctx);
  return { ctx, ...definitions };
}
function preview(op, values, ctx) {
  const { scope } = ctx;
  const details = op.preview?.(values) ?? {};
  return {
    title: op.label,
    target: details.target ?? scope.resource,
    summary: details.summary ?? op.description,
    changes: {
      Environment: scope.app + " · " + scope.environment,
      Project: scope.project,
      Region: scope.region,
      ...Object.fromEntries(
        op.fields
          .filter((f) => Object.hasOwn(values, f.key))
          .map((f) => {
            const value = values[f.key];
            return [
              f.label,
              f.options?.find((o) => o.value === value)?.label ??
                (typeof value === "boolean"
                  ? value
                    ? "On"
                    : "Off"
                  : String(value || (value === 0 ? 0 : "None"))),
            ];
          }),
      ),
      ...details.changes,
    },
    warnings: [
      ...(details.warnings || []),
      ...(op.destructive
        ? [
            "This action may remove or replace sandbox data. Review the exact target.",
          ]
        : []),
    ],
    destructive: !!op.destructive,
    readOnly: !!op.readOnly,
  };
}
function getAction(operations, id) {
  const op = operations.get(id);
  ensure(op, "This action is outside the selected role or scope.", 403);
  ensure(!op.disabled, op.disabled, 409);
  return op;
}

// Each authenticated session owns an independent in-memory sandbox. This code has
// no provider adapter, token, global state file or route into the IAM preview.
export function createLab() {
  let db = world();
  const drafts = new Map();
  return function lab(method, url, body, version) {
    if (method === "GET" && url.pathname === "/api/lab") {
      const keys = [...url.searchParams.keys()];
      ensure(
        keys.every((k) => ["role", "scope"].includes(k)) &&
          new Set(keys).size === keys.length,
        "Invalid scope query.",
      );
      const role = url.searchParams.get("role");
      const info = overview(db, role);
      if (!url.searchParams.has("scope")) return info;
      const { ctx, render } = selection(
        db,
        role,
        url.searchParams.get("scope"),
      );
      const views = render();
      const deploymentActions =
        views.find((view) => view.id === "deployments")?.actions ?? [];
      const reviewAction = deploymentActions.find(
        (action) => action.id === "review-staged-deployment",
      );
      const deployAction = deploymentActions.find(
        (action) => action.id === "start-deployment",
      );
      const count = ctx.state.pending.length;
      return {
        ...info,
        ...(count && reviewAction
          ? { stagedDeployment: { count, reviewAction, deployAction } }
          : {}),
        scope: safeScope(ctx.scope, ctx.member),
        stack: ctx.member ? undefined : stack(ctx),
        views,
        events: ctx.events
          .filter((e) => role === "admin" || e.role === role)
          .slice(0, 30),
      };
    }
    ensure(
      method === "POST" &&
        ["/api/lab/review", "/api/lab/apply"].includes(url.pathname) &&
        !url.search,
      "Unknown sandbox route.",
      404,
    );
    ensure(
      body && typeof body === "object" && !Array.isArray(body),
      "Check request fields.",
    );
    const { role, scope } = body;
    const next = structuredClone(db);
    const { ctx, operations, project } = selection(next, role, scope);
    ensure(version === String(db.version), conflict, 409);
    for (const [id, d] of drafts)
      if (d.expires <= Date.now() || d.version !== version) drafts.delete(id);
    if (url.pathname === "/api/lab/review") {
      exact(body, ["role", "scope", "action", "values"]);
      const op = getAction(operations, body.action);
      const values = validate(op.fields, body.values);
      const summary = preview(op, values, ctx);
      const id = randomUUID();
      if (drafts.size >= 48) drafts.delete(drafts.keys().next().value);
      drafts.set(id, {
        scope,
        role,
        version,
        action: op.id,
        values,
        summary,
        expires: Date.now() + 300000,
      });
      return { id, ...summary };
    }
    exact(body, ["role", "scope", "id"]);
    const draft = drafts.get(body.id);
    ensure(draft, conflict, 409);
    ensure(
      draft.scope === scope && draft.role === role,
      "Review the change in its original account and role.",
      403,
    );
    drafts.delete(body.id);
    const op = getAction(operations, draft.action);
    const values = validate(op.fields, draft.values);
    ensure(
      isDeepStrictEqual(draft.summary, preview(op, values, ctx)),
      conflict,
      409,
    );
    const output = op.run(values);
    ensure(
      output &&
        [
          "verified",
          "inspected",
          "pending",
          "partial",
          "failed",
          "unknown",
        ].includes(output.status) &&
        output.title &&
        output.detail,
      "Invalid simulation result.",
      500,
    );
    const { recordFailure, ...publicOutput } = output;
    const result = { ...project(publicOutput), id: body.id };
    if (op.readOnly) return result;
    if (
      result.status === "unknown" ||
      (result.status === "failed" && recordFailure !== true)
    ) {
      db.events.unshift({
        id: body.id,
        time: now(),
        role,
        scope,
        action: op.id,
        result: result.status,
        detail: op.label,
      });
      db.events.length = Math.min(db.events.length, 250);
      return result;
    }
    reconcileAttachments(ctx);
    pruneRetiredIntegrationMetadata(next, ctx.scope.project);
    next.events.unshift({
      id: body.id,
      time: now(),
      role,
      scope,
      action: op.id,
      result: result.status,
      detail: result.title,
    });
    next.events = next.events.slice(0, 250);
    next.version++;
    ensure(
      JSON.stringify(next).length < 2_000_000,
      "Sandbox limit reached. Start a fresh session.",
      409,
    );
    db = next;
    drafts.clear();
    return result;
  };
}
