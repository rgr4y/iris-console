import * as jobProvider from "./job-provider.js";
import { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { snapshots } from "./cache.js";

const jobs = [
  "notarydash-migrate",
  "notarydash-artisan-up",
  "notarydash-artisan-down",
];
function requireCondition(ok, code, message) {
  if (!ok) throw Object.assign(new Error(message), { code });
}

export function createLiveJobs(filename, provider, stored = snapshots) {
  requireCondition(
    isAbsolute(filename || ""),
    503,
    "Job audit storage unavailable",
  );
  closeSync(openSync(filename, "a", 0o600));
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, actor TEXT NOT NULL, job TEXT NOT NULL, state TEXT NOT NULL, operation TEXT, execution TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS job_events(id INTEGER PRIMARY KEY, run TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL);`);
  const sessions = new WeakMap();
  const publicReceipt = (row) => ({
    ...row,
    hasOperation: Boolean(row.hasOperation),
  });
  const receipt = (id) =>
    publicReceipt(
      db
        .prepare(
          "SELECT id,actor,job,state,execution,createdAt,updatedAt,(operation IS NOT NULL) AS hasOperation FROM runs WHERE id=?",
        )
        .get(id),
    );
  function write(sql, args, id, state, now) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = db.prepare(sql).run(...args);
      if (result.changes)
        db.prepare("INSERT INTO job_events(run,state,at) VALUES(?,?,?)").run(
          id,
          state,
          now,
        );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  async function handle({
    path,
    method,
    body = {},
    signed,
    isCurrentSession,
    cached = false,
  }) {
    const actor = signed?.db?.users?.[0];
    const valid = () =>
      requireCondition(
        actor?.id === "google" &&
          typeof actor.email === "string" &&
          actor.email &&
          signed.expires > Date.now() &&
          typeof isCurrentSession === "function" &&
          isCurrentSession(),
        401,
        "Sign in to run jobs",
      );
    valid();
    const authorize = async (job) => {
      requireCondition(jobs.includes(job), 400, "Unknown job");
      requireCondition(
        (await provider.authorize(actor.email, job)) === true,
        403,
        "Job access denied",
      );
      valid();
    };
    if (path === "/api/live-jobs" && method === "GET" && cached) {
      // Per-job access is as of this account's last live read; the live read
      // that follows rechecks it, and Execute rechecks it on the server.
      const snapshot = await stored.read("live-jobs", actor.email);
      valid();
      return snapshot;
    }
    if (path === "/api/live-jobs" && method === "GET") {
      const permissions = await Promise.all(
        jobs.map(async (id) => {
          try {
            if ((await provider.authorize(actor.email, id)) !== true)
              return { id, allowed: false, latest: null };
            // Last execution comes from Cloud Run, so runs started outside Iris show too.
            const latest = await Promise.resolve(provider.latest?.(id)).catch(
              () => undefined,
            );
            return { id, allowed: true, latest };
          } catch (error) {
            if (error?.code === 403)
              return { id, allowed: false, latest: null };
            throw error;
          }
        }),
      );
      valid();
      const allowed = new Set(
        permissions.filter((p) => p.allowed).map((p) => p.id),
      );
      const history = db
        .prepare(
          "SELECT id,actor,job,state,execution,createdAt,updatedAt,(operation IS NOT NULL) AS hasOperation FROM runs ORDER BY createdAt DESC LIMIT 100",
        )
        .all()
        .filter((r) => allowed.has(r.job))
        .map(publicReceipt);
      return stored.save("live-jobs", actor.email, {
        jobs: permissions,
        history,
        checkedAt: Date.now(),
      });
    }
    requireCondition(method === "POST", 405, "Method not allowed");
    let cache = sessions.get(signed);
    if (!cache) {
      cache = new Map();
      sessions.set(signed, cache);
    }
    const field =
      path === "/api/live-jobs/review"
        ? "job"
        : path === "/api/live-jobs/execute"
          ? "token"
          : path === "/api/live-jobs/status"
            ? "id"
            : null;
    requireCondition(
      field &&
        body &&
        Object.keys(body).length === 1 &&
        typeof body[field] === "string",
      400,
      "Invalid job request",
    );
    if (field === "job") {
      await authorize(body.job);
      for (const [key, draft] of cache)
        if (draft.expiresAt < Date.now()) cache.delete(key);
      requireCondition(cache.size < 64, 429, "Too many active confirmations");
      const token = randomUUID(),
        expiresAt = Math.min(signed.expires, Date.now() + 120000);
      cache.set(token, { job: body.job, expiresAt });
      return { token, expiresAt, job: body.job };
    }
    if (field === "token") {
      const draft = cache.get(body.token);
      requireCondition(
        draft && draft.expiresAt > Date.now(),
        409,
        "Review this job again",
      );
      await authorize(draft.job);
      valid();
      requireCondition(
        draft.expiresAt > Date.now(),
        409,
        "Review this job again",
      );
      if (draft.id) return receipt(draft.id);
      const id = randomUUID(),
        now = Date.now();
      // Commit before dispatch. A crash or ambiguous provider error leaves an unknown outcome.
      write(
        "INSERT INTO runs(id,actor,job,state,createdAt,updatedAt) VALUES(?,?,?,'unknown',?,?)",
        [id, actor.email, draft.job, now, now],
        id,
        "dispatching",
        now,
      );
      draft.id = id;
      let op;
      try {
        op = await provider.start(draft.job);
      } catch {
        op = null;
      }
      if (typeof op !== "string" || !op) {
        const at = Date.now();
        write(
          "UPDATE runs SET updatedAt=? WHERE id=?",
          [at, id],
          id,
          "unknown",
          at,
        );
        return receipt(id);
      }
      const at = Date.now();
      write(
        "UPDATE runs SET operation=?,state='submitted',updatedAt=? WHERE id=?",
        [op, at, id],
        id,
        "submitted",
        at,
      );
      return receipt(id);
    }
    const row = db
      .prepare("SELECT * FROM runs WHERE id=?")
      .get(body.id);
    requireCondition(row, 404, "Unknown execution");
    await authorize(row.job);
    if (
      row.operation &&
      !["succeeded", "failed", "cancelled"].includes(row.state)
    ) {
      const next = await provider.status(row.job, row.operation);
      valid();
      const at = Date.now();
      if (
        next.state !== row.state ||
        (next.execution && next.execution !== row.execution)
      )
        write(
          "UPDATE runs SET state=?,execution=COALESCE(?,execution),updatedAt=? WHERE id=? AND state=? AND updatedAt=?",
          [
            next.state,
            next.execution ?? null,
            at,
            row.id,
            row.state,
            row.updatedAt,
          ],
          row.id,
          next.state,
          at,
        );
    }
    return receipt(row.id);
  }
  return { handle, close: () => db.close() };
}
let instance;
export async function handleLiveJobs(request) {
  requireCondition(
    process.env.IRIS_LIVE_JOBS === "1",
    503,
    "Live jobs disabled",
  );
  instance ??= createLiveJobs(process.env.IRIS_JOB_AUDIT_DB, jobProvider);
  return instance.handle(request);
}
