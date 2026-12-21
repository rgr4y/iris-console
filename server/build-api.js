import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, openSync, closeSync } from "node:fs";
import { readerToken } from "./run-inventory.js";
import { buildFeed } from "./build-feed.js";
import { listTriggers, runTrigger } from "./build-triggers.js";
import { check } from "./policy.js";
import { snapshots } from "./cache.js";

const reviews = new WeakMap();
const split = (value) =>
  value
    ?.split(",")
    .map((x) => x.trim())
    .filter(Boolean) ?? [];
const includes = (value, email) =>
  !!email && split(value?.toLowerCase()).includes(email.toLowerCase());
function audit() {
  const dir = join(homedir(), ".config", "iris-console", "builds");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "runs.sqlite");
  closeSync(openSync(path, "a", 0o600));
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, actor TEXT, project TEXT, region TEXT, trigger TEXT, branch TEXT, submitted INTEGER, outcome TEXT, build TEXT)",
  );
  return db;
}
function claim(ticket, actor) {
  const db = audit();
  try {
    const params = [ticket.project, ticket.region, ticket.id, ticket.branch];
    const now = Date.now();
    const result = db
      .prepare(
        "INSERT OR IGNORE INTO runs SELECT ?,?,?,?,?,?,?, 'pending',NULL WHERE NOT EXISTS (SELECT 1 FROM runs WHERE project=? AND region=? AND trigger=? AND branch=? AND submitted>? AND outcome != 'denied')",
      )
      .run(ticket.token, actor, ...params, now, ...params, now - 60000);
    check(
      result.changes === 1,
      409,
      "A run was already submitted. Refresh builds before trying again.",
    );
  } finally {
    db.close();
  }
  return (outcome, build = null) => {
    const db = audit();
    try {
      db.prepare("UPDATE runs SET outcome=?,build=? WHERE id=?").run(
        outcome,
        build,
        ticket.token,
      );
    } finally {
      db.close();
    }
  };
}

async function permission(request, url, key) {
  try {
    return (
      (await request(url, { permissions: [key] })).permissions?.includes(
        key,
      ) === true
    );
  } catch {
    return false;
  }
}

export async function buildsApi({
  signed,
  current,
  action,
  body,
  env = process.env,
  tokenFor = readerToken,
  send = fetch,
  reserve = claim,
  cached = false,
  cache = snapshots,
}) {
  const email = signed.account?.email;
  const project = env.IRIS_RUN_PROJECT,
    projectNumber = env.IRIS_RUN_PROJECT_NUMBER,
    reader = env.IRIS_RUN_READER;
  check(
    includes(env.IRIS_RUN_VIEWERS, email),
    403,
    "Build visibility is not assigned.",
  );
  check(
    /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project || "") &&
      /^[a-z][a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(
        reader || "",
      ),
    503,
    "Configure the inventory reader.",
  );
  const regions = [...new Set([...split(env.IRIS_RUN_REGIONS), "global"])];
  check(
    regions.length <= 13 &&
      regions.every((x) => /^(global|[a-z]+-[a-z]+[0-9]+)$/.test(x)),
    503,
    "Invalid build regions.",
  );
  const operator = includes(env.IRIS_BUILD_OPERATORS, email);
  const allowed = split(env.IRIS_BUILD_TRIGGERS);
  const fresh = Date.now() < (signed.authenticatedAt ?? 0) + 900000;
  if (action !== "list") {
    check(operator, 403, "Manual builds are not assigned to this account.");
    check(fresh, 403, "Sign in again to authorize a manual build.");
  }
  const runnable = (region, t) =>
    operator && t.branch === "main" && allowed.includes(region + "/" + t.id);
  if (action === "list" && cached) {
    // Same checks as a live read; who may run what and sign-in age are
    // recomputed now, not replayed from the snapshot.
    const snapshot = await cache.read("builds", email);
    check(current(), 401, "Session expired.");
    return (
      snapshot && {
        ...snapshot,
        fresh,
        groups: snapshot.groups.map((g) => ({
          ...g,
          triggers: g.triggers?.map((t) => ({
            ...t,
            allowed: runnable(g.region, t),
          })),
        })),
      }
    );
  }
  const token = await tokenFor(reader).catch(() => null);
  check(token, 503, "Build credentials unavailable.");
  const signal = AbortSignal.timeout(20000);
  let submitted = false;
  async function request(url, payload) {
    const u = new URL(url);
    check(
      [
        "https://run.googleapis.com",
        "https://cloudbuild.googleapis.com",
        "https://cloudresourcemanager.googleapis.com",
        "https://iam.googleapis.com",
      ].includes(u.origin),
      403,
    );
    if (payload && !u.pathname.endsWith(":testIamPermissions")) {
      check(
        action === "execute" &&
          u.origin === "https://cloudbuild.googleapis.com" &&
          u.pathname.endsWith(":run") &&
          current() &&
          !submitted,
        403,
      );
      submitted = true;
    }
    const response = await send(url, {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: payload ? JSON.stringify(payload) : undefined,
      signal,
      redirect: "error",
    });
    if (!response.ok)
      throw Object.assign(Error("Build provider rejected the request"), {
        status: response.status,
      });
    return response.json();
  }
  const context = (region) => ({ region, project, projectNumber, request });
  if (action === "list") {
    const groups = await Promise.all(
      regions.map(async (region) => {
        const ctx = context(region);
        const [feed, triggers] = await Promise.allSettled([
          buildFeed(ctx),
          listTriggers(ctx),
        ]);
        return {
          region,
          ...(feed.status === "fulfilled"
            ? feed.value
            : { feedError: "Build history unavailable in " + region }),
          ...(triggers.status === "fulfilled"
            ? {
                triggers: triggers.value.map(({ serviceAccount, ...t }) => ({
                  ...t,
                  allowed: runnable(region, t),
                })),
              }
            : { triggerError: "Trigger list unavailable in " + region }),
        };
      }),
    );
    check(current(), 401, "Session expired.");
    return cache.save("builds", email, {
      project,
      groups,
      fresh,
      checkedAt: new Date().toISOString(),
    });
  }
  if (action === "review") {
    const { id, region } = body;
    check(
      typeof id === "string" &&
        regions.includes(region) &&
        allowed.includes(region + "/" + id),
      403,
      "Trigger not assigned.",
    );
    const t = (await listTriggers(context(region)).catch(() => [])).find(
      (t) => t.id === id,
    );
    check(
      t && !t.reason && !t.disabled && t.branch === "main",
      409,
      "This trigger is no longer available for main.",
    );
    const missing = [];
    if (
      !(await permission(
        request,
        "https://cloudresourcemanager.googleapis.com/v1/projects/" +
          project +
          ":testIamPermissions",
        "cloudbuild.builds.create",
      ))
    )
      missing.push("cloudbuild.builds.create on " + project);
    if (
      !t.serviceAccount ||
      !(await permission(
        request,
        "https://iam.googleapis.com/v1/" +
          t.serviceAccount +
          ":testIamPermissions",
        "iam.serviceAccounts.actAs",
      ))
    )
      missing.push(
        "iam.serviceAccounts.actAs on " +
          (t.serviceAccount?.split("/").pop() || "the trigger account"),
      );
    check(current(), 401, "Session expired.");
    const ticket = {
      token: randomUUID(),
      project,
      region,
      id,
      branch: t.branch,
      expires: Date.now() + 120000,
    };
    reviews.delete(signed);
    if (!missing.length) reviews.set(signed, { ...ticket, email, trigger: t });
    return {
      ...ticket,
      token: missing.length ? undefined : ticket.token,
      missing,
      name: t.name,
      repo: t.repo,
      approval: t.approval,
    };
  }
  const ticket = reviews.get(signed);
  check(
    action === "execute" &&
      ticket &&
      ticket.email === email &&
      ticket.token === body.token &&
      body.confirm === true &&
      ticket.expires > Date.now() &&
      ticket.project === project &&
      regions.includes(ticket.region) &&
      allowed.includes(ticket.region + "/" + ticket.id),
    409,
    "Review this trigger again.",
  );
  reviews.delete(signed);
  check(current(), 401, "Session expired.");
  const finish = reserve(ticket, email);
  let result;
  try {
    result = await runTrigger(
      context(ticket.region),
      ticket.id,
      ticket.branch,
      ticket.trigger,
    );
  } catch (e) {
    const denied = !submitted || [400, 401, 403, 404, 409].includes(e.status);
    finish(denied ? "denied" : "unknown");
    check(
      false,
      denied ? 409 : 502,
      denied
        ? "Build was not started. Review the trigger and permissions again."
        : "Submission uncertain. Check build history before retrying.",
    );
  }
  finish("accepted", result.buildId || result.operation);
  return result;
}
