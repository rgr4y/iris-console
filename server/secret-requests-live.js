// Live secret and config change requests for signed Google sessions.
//
// Server environment (names only; values stay on the host):
//   IRIS_SECRET_WRITER       service account Iris impersonates to add versions; unset = disabled
//   IRIS_SECRET_TIERS        absolute path to the private tier map JSON:
//                            { "secrets": { "<name>": { "tier": "config"|"secret", "services": [...] } } }
//   IRIS_SECRET_REQUESTS_DB  absolute path to the request and audit SQLite file (0600)
//   IRIS_SECRET_REQUESTERS   comma-separated verified emails who may request
//   IRIS_SECRET_APPROVERS    comma-separated verified emails who may approve or deny
//   IRIS_RUN_PROJECT         Google Cloud project ID for Secret Manager
//
// The proposed value waits in the SQLite file until the request is decided,
// expires or is superseded, then it is cleared. Secret-tier values never leave
// the server: responses and notifications carry a fingerprint at most.
import { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import { readFileSync, closeSync, openSync, chmodSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { check } from "./policy.js";
import { readerToken } from "./run-inventory.js";
import { channelFile, fileStore, notify as deliver } from "./notify.js";

const ttl = 72 * 3600 * 1000;
const names = {
  config: /^notarydash-prod-cfg-[a-z0-9]+(?:-[a-z0-9]+)*$/,
  secret: /^notarydash-prod-sec-[a-z0-9]+(?:-[a-z0-9]+)*$/,
};
const fingerprint = (value) =>
  "sha256:" + createHash("sha256").update(value).digest("hex").slice(0, 12);
const emails = (value) =>
  (value || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

export function readTiers(file) {
  check(isAbsolute(file || ""), 503, "Secret tier map is not configured");
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    check(false, 503, "Secret tier map is unreadable");
  }
  const secrets = new Map();
  for (const [name, entry] of Object.entries(data?.secrets ?? {})) {
    check(
      /^[a-z0-9-]{1,80}$/.test(name) &&
        ["config", "secret"].includes(entry?.tier) &&
        Array.isArray(entry.services ?? []) &&
        (entry.services ?? []).every((s) => /^[a-z0-9-]{1,63}$/.test(s)),
      503,
      "Secret tier map is invalid",
    );
    secrets.set(name, { tier: entry.tier, services: entry.services ?? [] });
  }
  return secrets;
}

// Secret Manager through the impersonated writer. latest() returns null when the
// secret or its versions do not exist.
export function googleProvider({ project, writer, tokenFor = readerToken, send = fetch }) {
  check(
    /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project || "") &&
      /^[a-z][a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer || ""),
    503,
    "Check the secret writer configuration.",
  );
  const base = "https://secretmanager.googleapis.com/v1/projects/" + project + "/secrets";
  // Impersonated tokens last 10 minutes; reuse one for 5 instead of minting per call.
  let cached = { token: null, until: 0 };
  async function call(path, init = {}) {
    if (Date.now() >= cached.until) {
      const token = await tokenFor(writer).catch(() => null);
      check(token, 503, "Secret writer credentials unavailable. Check impersonation.");
      cached = { token, until: Date.now() + 300000 };
    }
    const token = cached.token;
    const response = await send(base + path, {
      ...init,
      headers: {
        Authorization: "Bearer " + token,
        ...(init.body && { "Content-Type": "application/json" }),
      },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok)
      throw Object.assign(
        Error(
          response.status === 403
            ? "Secret Manager denied the writer account. Check its IAM."
            : "Secret Manager error " + response.status,
        ),
        { status: response.status, code: 502 },
      );
    return data;
  }
  const number = (name) => {
    const value = Number(String(name).split("/").at(-1));
    check(Number.isSafeInteger(value) && value > 0, 502, "Unexpected Secret Manager response");
    return value;
  };
  return {
    async latest(secret) {
      try {
        return number((await call("/" + secret + "/versions/latest")).name);
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    async access(secret, version) {
      const data = await call("/" + secret + "/versions/" + version + ":access");
      return Buffer.from(data.payload?.data ?? "", "base64").toString("utf8");
    },
    async create(secret, tier) {
      try {
        await call("?secretId=" + secret, {
          method: "POST",
          body: JSON.stringify({ replication: { automatic: {} }, labels: { tier } }),
        });
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    },
    async add(secret, value) {
      const data = await call("/" + secret + ":addVersion", {
        method: "POST",
        body: JSON.stringify({ payload: { data: Buffer.from(value).toString("base64") } }),
      });
      return number(data.name);
    },
  };
}

export function createLiveRequests({
  filename,
  provider,
  tiers,
  requesters,
  approvers,
  notify = async () => [],
  now = Date.now,
}) {
  check(isAbsolute(filename || ""), 503, "Request storage unavailable");
  closeSync(openSync(filename, "a", 0o600));
  chmodSync(filename, 0o600);
  const db = new DatabaseSync(filename);
  // secure_delete overwrites cleared proposed values instead of leaving them in free pages.
  db.exec(`PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, kind TEXT NOT NULL, secret TEXT NOT NULL,
      tier TEXT NOT NULL, baseVersion INTEGER NOT NULL, services TEXT NOT NULL, reason TEXT NOT NULL,
      requester TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      proposed TEXT, fingerprint TEXT NOT NULL, notified TEXT, decidedBy TEXT, decided INTEGER,
      note TEXT, appliedVersion INTEGER);
    CREATE TABLE IF NOT EXISTS request_audit(id INTEGER PRIMARY KEY, request TEXT NOT NULL,
      at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);`);
  const row = (id) => db.prepare("SELECT * FROM requests WHERE id=?").get(id);
  const log = (request, actor, action, detail) =>
    db
      .prepare("INSERT INTO request_audit(request,at,actor,action,detail) VALUES(?,?,?,?,?)")
      .run(request, now(), actor, action, detail);
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  // Terminal transitions clear the proposed value in the same statement.
  const finish = (id, from, status, actor, detail, extra = {}) =>
    tx(() => {
      const fields = { ...extra, status };
      const sets = Object.keys(fields).map((key) => key + "=?");
      const terminal = !["Pending", "Applying"].includes(status);
      const changed = db
        .prepare(
          "UPDATE requests SET " + sets.join(",") + (terminal ? ",proposed=NULL" : "") +
            " WHERE id=? AND status=?",
        )
        .run(...Object.values(fields), id, from).changes;
      if (changed) log(id, actor, status, detail);
      return changed;
    });
  // An approval interrupted by a crash may or may not have written. Never retry it blindly.
  for (const item of db.prepare("SELECT id FROM requests WHERE status='Applying'").all())
    finish(item.id, "Applying", "Unknown", "iris", "Interrupted during approval; check Secret Manager");
  function expire() {
    for (const item of db
      .prepare("SELECT id FROM requests WHERE status='Pending' AND expires<=?")
      .all(now()))
      finish(item.id, "Pending", "Expired", "iris", "Expired after 72 hours; proposed value cleared");
  }
  const view = (item, { values } = {}) => ({
    id: item.id,
    kind: item.kind,
    secret: item.secret,
    tier: item.tier,
    baseVersion: item.baseVersion,
    services: JSON.parse(item.services),
    reason: item.reason,
    requester: item.requester,
    status: item.status,
    created: new Date(item.created).toISOString(),
    expires: new Date(item.expires).toISOString(),
    notified: item.notified ?? "",
    proposed: item.fingerprint,
    ...(item.decidedBy && { decidedBy: item.decidedBy }),
    ...(item.decided && { decided: new Date(item.decided).toISOString() }),
    ...(item.note && { note: item.note }),
    ...(item.appliedVersion && { appliedVersion: item.appliedVersion }),
    ...(values && { values }),
  });
  // Tier map entries plus keys added through approved requests.
  function known() {
    const map = new Map(tiers());
    for (const item of db
      .prepare("SELECT secret,tier,services FROM requests WHERE kind='add' AND status='Approved'")
      .all())
      if (!map.has(item.secret))
        map.set(item.secret, { tier: item.tier, services: JSON.parse(item.services) });
    return map;
  }
  async function announce(item, title, body, type) {
    let results = [];
    try {
      results = await notify({ title, body, type });
    } catch {}
    const summary =
      results.map((r) => r.label + ": " + r.status).join(", ") || "No notification channels";
    db.prepare("UPDATE requests SET notified=? WHERE id=?").run(summary, item.id);
  }

  async function handle({ path, method, body = {}, email, current }) {
    const me = String(email || "").toLowerCase();
    const valid = () => check(me && current(), 401, "Session expired. Sign in again.");
    valid();
    const requester = emails(requesters).includes(me);
    const approver = emails(approvers).includes(me);
    check(requester || approver, 403, "Change requests are not assigned to this account.");
    expire();

    if (method === "GET" && path === "/api/secret-requests") {
      const map = known();
      let unreadable = 0;
      const secrets = await Promise.all(
        [...map].map(async ([id, entry]) => {
          let version = null;
          try {
            version = await provider.latest(id);
          } catch {
            unreadable++;
          }
          return { id, tier: entry.tier, services: entry.services, version };
        }),
      );
      valid();
      const items = approver
        ? db.prepare("SELECT * FROM requests ORDER BY created DESC LIMIT 200").all()
        : db
            .prepare("SELECT * FROM requests WHERE requester=? ORDER BY created DESC LIMIT 200")
            .all(me);
      return {
        live: true,
        me,
        requester,
        approver,
        checkedAt: new Date(now()).toISOString(),
        unreadable,
        requests: items.map((item) => view(item)),
        secrets,
        targets: [...new Set([...map.values()].flatMap((e) => e.services))].sort(),
      };
    }

    const detail = /^\/api\/secret-requests\/([0-9a-f-]{36})$/.exec(path);
    if (method === "GET" && detail) {
      const item = row(detail[1]);
      check(item && (approver || item.requester === me), 404, "Unknown request");
      // Approvers see config values while a request is pending; secret tier never.
      if (!(approver && item.tier === "config" && item.status === "Pending" && item.proposed !== null))
        return view(item);
      const currentValue =
        item.kind === "update" ? await provider.access(item.secret, item.baseVersion) : "";
      valid();
      return view(item, { values: { current: currentValue, proposed: item.proposed } });
    }

    if (method === "POST" && path === "/api/secret-requests") {
      check(requester, 403, "Requests are not assigned to this account.");
      const kind = body.kind;
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      check(
        ["update", "add"].includes(kind) &&
          typeof body.secret === "string" &&
          typeof body.value === "string" &&
          body.value.length > 0 &&
          body.value.length <= 64 * 1024 &&
          reason.length >= 3 &&
          reason.length <= 500,
        400,
        "Invalid change request",
      );
      const map = known();
      let item;
      if (kind === "update") {
        check(
          Object.keys(body).length === 5 && Number.isSafeInteger(body.baseVersion),
          400,
          "Invalid change request",
        );
        const entry = map.get(body.secret);
        check(entry, 404, "Unknown secret");
        check(entry.tier === "config", 403, "Secret-tier keys are changed directly in Secret Manager");
        const latest = await provider.latest(body.secret);
        check(latest !== null && body.baseVersion === latest, 409, "Secret version has changed");
        check(
          body.value !== (await provider.access(body.secret, latest)),
          409,
          "Secret value is unchanged",
        );
        item = { kind, secret: body.secret, tier: "config", baseVersion: latest, services: entry.services };
      } else {
        const targets = new Set([...map.values()].flatMap((e) => e.services));
        check(
          Object.keys(body).length === 6 &&
            ["config", "secret"].includes(body.tier) &&
            names[body.tier].test(body.secret) &&
            body.secret.length <= 80 &&
            Array.isArray(body.services) &&
            body.services.length > 0 &&
            new Set(body.services).size === body.services.length &&
            body.services.every((name) => targets.has(name)),
          400,
          "Invalid change request",
        );
        check(!map.has(body.secret), 409, "Secret already exists");
        check((await provider.latest(body.secret)) === null, 409, "Secret already exists");
        item = {
          kind,
          secret: body.secret,
          tier: body.tier,
          baseVersion: 0,
          services: [...body.services].sort(),
        };
      }
      valid();
      const created = now();
      item = {
        id: randomUUID(),
        ...item,
        reason,
        requester: me,
        status: "Pending",
        created,
        expires: created + ttl,
        fingerprint: fingerprint(body.value),
      };
      tx(() => {
        check(
          !db
            .prepare("SELECT 1 FROM requests WHERE secret=? AND status IN ('Pending','Applying')")
            .get(item.secret),
          409,
          "A request for this secret is already pending",
        );
        db.prepare(
          `INSERT INTO requests(id,kind,secret,tier,baseVersion,services,reason,requester,status,created,expires,proposed,fingerprint)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          item.id, item.kind, item.secret, item.tier, item.baseVersion, JSON.stringify(item.services),
          item.reason, item.requester, item.status, item.created, item.expires, body.value, item.fingerprint,
        );
        log(
          item.id,
          me,
          "Requested",
          (kind === "add" ? "Add " + item.tier + " secret" : "Update from v" + item.baseVersion) +
            " · " + reason,
        );
      });
      await announce(
        item,
        "Iris: change request for " + item.secret,
        me + " asks to " +
          (kind === "add" ? "add a " + item.tier + " secret" : "update from v" + item.baseVersion) +
          ". Reason: " + reason + "\nReview it under Requests.",
        "info",
      );
      return view(row(item.id));
    }

    const match = /^\/api\/secret-requests\/([0-9a-f-]{36})\/(approve|deny)$/.exec(path);
    check(match && method === "POST", 404, "Unknown request");
    check(approver, 403, "Approvals are not assigned to this account.");
    const [, id, decision] = match;
    const note = typeof body.note === "string" ? body.note.trim() : "";
    check(
      Object.keys(body).every((key) => key === "note" || key === "confirm") &&
        note.length <= 500 &&
        (decision === "deny" || body.confirm === true),
      400,
      "Invalid decision",
    );
    const before = row(id);
    check(before, 404, "Unknown request");
    check(before.status === "Pending", 409, "Request is " + before.status.toLowerCase());
    check(before.requester !== me, 403, "You cannot decide your own request");
    const decided = { decidedBy: me, decided: now(), ...(note && { note }) };
    const by = " · requested by " + before.requester + (note ? " · " + note : "");
    const tell = (item, title, type) =>
      announce(
        item,
        title,
        "Requested by " + item.requester + ", decided by " + me + (note ? ". Note: " + note : "."),
        type,
      );
    if (decision === "deny") {
      check(finish(id, "Pending", "Denied", me, "Proposed value cleared" + by, decided), 409, "Request changed. Refresh.");
      await tell(before, "Iris: denied change to " + before.secret, "warning");
      return view(row(id));
    }
    // Claim before touching Secret Manager so a second approval cannot write twice.
    const claimed = tx(() => {
      const changed = db
        .prepare("UPDATE requests SET status='Applying',decidedBy=?,decided=? WHERE id=? AND status='Pending'")
        .run(me, decided.decided, id).changes;
      if (changed) log(id, me, "Applying", "Approval started" + by);
      return changed;
    });
    check(claimed, 409, "Request changed. Refresh.");
    const item = row(id);
    const revert = (why) =>
      tx(() => {
        db.prepare("UPDATE requests SET status='Pending',decidedBy=NULL,decided=NULL WHERE id=? AND status='Applying'").run(id);
        log(id, me, "Pending", why);
      });
    let latest;
    try {
      latest = await provider.latest(item.secret);
    } catch {
      revert("Version check failed; nothing written");
      check(false, 502, "Secret Manager is unavailable. Nothing was written.");
    }
    const expected = item.kind === "update" ? item.baseVersion : null;
    if (latest !== expected) {
      finish(id, "Applying", "Superseded", me,
        (item.kind === "add" ? "Secret now exists" : "Latest is v" + latest + ", request was from v" + item.baseVersion) + by,
        decided);
      await tell(item, "Iris: change to " + item.secret + " superseded", "warning");
      check(false, 409, "Secret changed since the request. Ask for a new request.");
    }
    if (!current()) {
      revert("Session ended before writing; nothing written");
      valid();
    }
    let applied;
    try {
      if (item.kind === "add") await provider.create(item.secret, item.tier);
      applied = await provider.add(item.secret, item.proposed);
    } catch {
      let after;
      try {
        after = await provider.latest(item.secret);
      } catch {}
      if (after === expected) {
        revert("Write failed; nothing written");
        check(false, 502, "Secret Manager rejected the write. Nothing was written.");
      }
      finish(id, "Applying", "Unknown", me, "Write outcome unknown; check Secret Manager" + by, decided);
      check(false, 502, "Write outcome unknown. Check Secret Manager before retrying.");
    }
    finish(id, "Applying", "Approved", me,
      "Wrote v" + applied + (item.kind === "add" ? " (new " + item.tier + " secret)" : "") + by,
      { ...decided, appliedVersion: applied });
    await tell(item, "Iris: approved change to " + item.secret + " (v" + applied + ")", "success");
    return view(row(id));
  }

  const audit = (limit = 250) =>
    db.prepare("SELECT * FROM request_audit ORDER BY id DESC LIMIT ?").all(limit);
  return { handle, audit, close: () => db.close() };
}

let instance;
export function liveRequestsEnabled(env = process.env) {
  return Boolean(env.IRIS_SECRET_WRITER);
}
export async function handleLiveRequests(request, env = process.env) {
  check(liveRequestsEnabled(env), 404, "Live requests disabled");
  instance ??= createLiveRequests({
    filename: env.IRIS_SECRET_REQUESTS_DB,
    provider: googleProvider({ project: env.IRIS_RUN_PROJECT, writer: env.IRIS_SECRET_WRITER }),
    tiers: () => readTiers(env.IRIS_SECRET_TIERS),
    requesters: env.IRIS_SECRET_REQUESTERS,
    approvers: env.IRIS_SECRET_APPROVERS,
    notify: (message) => deliver(fileStore(channelFile(env)).load(), message, { env }),
  });
  return instance.handle(request);
}
