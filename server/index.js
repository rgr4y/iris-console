import {authenticate,session} from "./login.js";
import http from "node:http";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { people, sets, catalog, effective, check, edit } from "./policy.js";
import { fixture, revisionList, short, web, job } from "./google.js";
import { resources } from "./fixtures.js";
const root = fileURLToPath(new URL("../", import.meta.url));
import { iamPath, mapping, probe } from "./iam.js";
const live = process.argv.includes("--iam-live");
let liveProbe;
if (live) {
  if (process.stdin.isTTY)
    throw Error("Pipe a short-lived Google access token to npm run iam");
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 16384) throw Error("Invalid token length");
  }
  liveProbe = probe(input.trim());
}
const port = Number(process.env.PORT || (live ? 4785 : 4783));
const host = "127.0.0.1:" + port;
const sandbox = live || process.argv.includes("--ephemeral");
const file = root + ".local/state.json";
const initial = () => ({
  users: structuredClone(people),
  version: 1,
  resources: structuredClone(resources),
  serving: short(revisionList[0].name),
  operations: [],
  audit: [],
});
let shared =
  !sandbox && existsSync(file) ? JSON.parse(readFileSync(file)) : initial();
function commit(next) {
  if (!sandbox) {
    mkdirSync(root + ".local", { recursive: true, mode: 0o700 });
    writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  }
  shared = next;
}
function dispatch(method, url, body, actorId, version, signed, db=signed?signed.db:shared) {
  const path = url.pathname;
  const save=next=>{if(signed)signed.db=next;else commit(next)}
  if(signed){
    check(actorId==="google",403,"Sign out before switching identities")
    if(path.includes("/services/"))check(path===web||path===web+"/revisions",403,"Only the web service is covered")
  }

  const actor = db.users.find((user) => user.id === actorId);
  check(actor, 401, "Select a fixture identity");
  const permissions = effective(actor);
  const allow = (key) =>
    check(permissions.includes(key), 403, "Missing permission: " + key);
  const can = (key) => permissions.includes(key);
  if (method === "GET" && path === "/api/session") {
    return {
      ...(signed?{google:true,expires:signed.expires,users:[actor],sets,catalog}:{}),
      iamMode: live ? "google" : "fixture",
      actor: actor.id,
      identities: db.users.map(({ id, name }) => ({ id, name })),
      version: db.version,
      permissions,
      ...(can("releases.read") ? { serving: db.serving } : {}),
      ...(can("access.read") ? { users: db.users, sets, catalog } : {}),
      ...(can("audit.read") ? { audit: db.audit } : {}),
      resources: db.resources
        .filter((row) =>
          can(
            ["Service", "Worker"].includes(row.kind)
              ? "compute.read"
              : row.kind === "Secret"
                ? "secrets.list"
                : "inventory.read",
          ),
        )
        .map(({ id, kind, detail }) => ({ id, kind, detail })),
    };
  }
  if (method === "POST" && path === iamPath) {
    check(
      Array.isArray(body.permissions) &&
        body.permissions.every(
          (item) => typeof item === "string" && !item.includes("*"),
        ),
    );
    const webPermissions = mapping;
    return {
      permissions: body.permissions.filter((item) =>
        actor.base.includes(webPermissions[item]),
      ),
    };
  }
  const changing = method === "PATCH" || (method === "POST" && path === job);
  const next = changing ? structuredClone(db) : db;
  const record = (status, target, detail) => ({
    id: randomUUID(),
    time: new Date().toISOString(),
    actor: actor.id,
    method,
    path,
    status,
    target,
    detail,
  });
  try {
    if (changing)
      check(
        version === String(db.version),
        409,
        "State has changed. Refresh and review the latest version.",
      );
    let result;
    let detail = "";
    if (method === "PATCH" && path.startsWith("/api/access/")) {
      if(!signed)allow("access.update");
      else check(path==="/api/access/google",403,"Only the session preview is editable")
      const user = next.users.find(
        (person) => path === "/api/access/" + person.id,
      );
      const change = edit(signed?{id:"preview"}:actor, user, body);
      const before = effective(user);
      Object.assign(user, change);
      const after = effective(user);
      detail =
        "Added: " +
        after.filter((key) => !before.includes(key)).join(", ") +
        " · Removed: " +
        before.filter((key) => !after.includes(key)).join(", ");
      result = { id: user.id, permissions: after };
    } else {
      result = fixture(next, method, url, body, allow);
      if (changing)
        detail =
          body.traffic?.[0]?.revision ||
          JSON.stringify(
            body.template?.scaling || body.scaling || "Fixed migration job",
          );
    }
    if (changing) {
      next.version++;
      next.audit.unshift(record("Applied", path.split("/").at(-1), detail));
      next.audit = next.audit.slice(0, 250);
      save(next);
    }
    return result;
  } catch (error) {
    if (error.code === 403 || (changing && error.code === 400)) {
      const denied = structuredClone(db);
      denied.audit.unshift(
        record("Rejected", path.split("/").at(-1), error.message),
      );
      denied.audit = denied.audit.slice(0, 250);
      save(denied);
    }
    throw error;
  }
}
http
  .createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const json = (code, value) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      check(
        req.headers.host === host &&
          (!req.headers.origin || req.headers.origin === "http://" + host),
        403,
        "Local origin required",
      );
      const url = new URL(req.url, "http://" + host);
      check(url.host === host, 403);
      if (req.method === "GET" && url.pathname === "/") {
        const html = readFileSync(root + "dist/index.html");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname === "/healthz")
        return json(200, {
          ok: true,
          mode: "fixtures",
          iamMode: live ? "google" : "fixture",
          project: "notarydash",
          region: "us-west1",
        });
      let body = {};
      if (req.method !== "GET") {
        check(["PATCH", "POST"].includes(req.method), 405);
        check(req.headers["content-type"] === "application/json", 415);
        let data = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          data += chunk;
          check(data.length < 32768, 413);
        }
        body = JSON.parse(data);
        check(body && typeof body === "object" && !Array.isArray(body));
      }
      if(!live && req.method==="POST" && ["/api/google/login","/api/google/logout"].includes(req.url)){
        check(req.headers.origin==="http://"+host&&req.headers["x-iris-login"]==="explicit",403,"Use the local sign-in button")
        return json(200,await authenticate(req,res,port,initial))
      }
      const signed=session(req,port).current
      if(req.headers["x-iris-demo-actor"]==="google")check(signed&&signed.expires>Date.now(),401,"Session expired. Sign in again.")
      if (live && url.pathname === iamPath && req.method === "POST") {
        check(
          req.headers.origin === "http://" + host &&
            req.headers["x-iris-iam"] === "google" &&
            !url.search,
          403,
          "Explicit same-origin check required",
        );
        return json(200, await liveProbe(body));
      }
      json(
        200,
        dispatch(
          req.method,
          url,
          body,
          req.headers["x-iris-demo-actor"],
          req.headers["if-match"],signed,
        ),
      );
    } catch (error) {
      const code = Number.isInteger(error.code)
        ? error.code
        : error instanceof SyntaxError
          ? 400
          : 500;
      json(code, {
        error: {
          code,
          message: code === 500 ? "Internal fixture error" : error.message,
          status:
            {
              400: "INVALID_ARGUMENT",
              401: "UNAUTHENTICATED",
              403: "PERMISSION_DENIED",
              404: "NOT_FOUND",
              409: "ABORTED",
              502: "UNAVAILABLE",
            }[code] || "UNKNOWN",
        },
      });
    }
  })
  .listen(port, "127.0.0.1", () =>
    console.log("Iris fixture server http://" + host),
  );
