import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { people, sets, catalog, effective, check, edit } from "./policy.js";
import { fixture, revisionList, short, job } from "./google.js";
import { resources, stackResource } from "./fixtures.js";
import { iamPath, mapping } from "./iam.js";
export const initial = () => ({
  users: structuredClone(people),
  version: 1,
  resources: structuredClone(resources),
  serving: short(revisionList[0].name),
  operations: [],
  audit: [],
});

export function createWorkspace({
  directory,
  liveProbe,
  ephemeral,
  isolatedSecrets,
}) {
  const secretValues = new Map();
  for (const resource of resources.filter((row) => row.kind === "Secret")) {
    secretValues.set(
      resource.id,
      resource.id === "notarydash-prod-dotenv"
        ? new Map([
            [25, "APP_ENV=fixture-old\n"],
            [26, "APP_ENV=fixture\nMESSAGE=synthetic example\n"],
          ])
        : new Map([[1, "Synthetic fixture value\n"]]),
    );
  }
  const live = Boolean(liveProbe);
  const file = directory && join(directory, "state.json");
  let shared =
    file && existsSync(file) ? JSON.parse(readFileSync(file)) : initial();
  function commit(next) {
    if (file) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
      renameSync(file + ".tmp", file);
    }
    shared = next;
  }
  return function dispatch(
    method,
    url,
    body,
    actorId,
    version,
    signed,
    db = signed ? signed.db : shared,
  ) {
    const path = url.pathname;
    const save = (next) => {
      if (signed) signed.db = next;
      else commit(next);
    };
    if (signed) {
      check(actorId === "google", 403, "Sign out before switching identities");
      check(
        path === "/api/session" || path === "/api/access/google",
        403,
        "Google sign-in does not grant Cloud Run access.",
      );
    }

    const actor = db.users.find((user) => user.id === actorId);
    check(actor, 401, "Select a fixture identity");
    const permissions = effective(actor);
    const allow = (key) =>
      check(permissions.includes(key), 403, "Missing permission: " + key);
    const can = (key) => permissions.includes(key);
    if (method === "GET" && path === "/api/session") {
      return {
        ...(signed
          ? {
              google: true,
              account: signed.account,
              expires: signed.expires,
              users: [actor],
              sets,
              catalog,
            }
          : {}),
        iamMode: live ? "google" : "fixture",
        actor: actor.id,
        identities: db.users.map(({ id, name }) => ({ id, name })),
        version: db.version,
        permissions,
        permissionHelp: Object.fromEntries(
          permissions.map((key) => [key, catalog[key]]),
        ),
        ...(can("releases.read") ? { serving: db.serving } : {}),
        ...(can("access.read") ? { users: db.users, sets, catalog } : {}),
        ...(can("audit.read") ? { audit: db.audit } : {}),
        resources: db.resources
          .concat(
            can("inventory.read")
              ? [
                  {
                    id: "notarydash-storage",
                    kind: "Object storage",
                    detail:
                      "Amazon S3 · Bucket inventory and health are unavailable.",
                  },
                ]
              : [],
          )
          .filter((row) =>
            can(
              ["Service", "Worker"].includes(row.kind)
                ? "compute.read"
                : row.kind === "Secret"
                  ? "secrets.list"
                  : "inventory.read",
            ),
          )
          .map(stackResource),
      };
    }
    if (path.startsWith("/api/secrets/")) {
      check(
        (isolatedSecrets || ephemeral) && !live && !signed && !url.search,
        403,
        "Isolated fixture required",
      );
      const match =
        /^\/api\/secrets\/([a-z0-9-]+)(?:\/(reveal|versions))?$/.exec(path);
      check(match, 404, "Unknown secret");
      const [, id, action] = match;
      allow("secrets.list");
      const versions = secretValues.get(id);
      check(versions, 404, "Unknown secret");
      const current = Math.max(...versions.keys());
      const metadata = () => ({
        id,
        version: Math.max(...versions.keys()),
        bindings:
          id === "notarydash-prod-dotenv"
            ? [
                { resource: "notarydash-web", kind: "Service", version: 26 },
                { resource: "notarydash-queue", kind: "Worker", version: 26 },
                {
                  resource: "notarydash-migrate",
                  kind: "Job",
                  version: "latest",
                },
                {
                  resource: "notarydash-scheduler",
                  kind: "Worker",
                  version: 25,
                },
              ]
            : [],
        complete: id === "notarydash-prod-dotenv",
        versions: [...versions.keys()].sort((a, b) => b - a),
      });
      if (method === "GET" && !action) return metadata();
      if (method === "POST" && action === "reveal") {
        allow("secrets.reveal");
        check(
          Object.keys(body).length === 1 && Number.isSafeInteger(body.version),
          400,
          "Invalid version request",
        );
        check(versions.has(body.version), 404, "Unknown version");
        return { value: versions.get(body.version), version: body.version };
      }
      if (method === "POST" && action === "versions") {
        allow("secrets.edit");
        check(
          version === String(db.version),
          409,
          "State has changed. Refresh and review the latest version.",
        );
        check(
          Object.keys(body).length === 3 &&
            Number.isSafeInteger(body.baseVersion) &&
            typeof body.value === "string" &&
            body.confirm === true,
          400,
          "Invalid version request",
        );
        check(body.baseVersion === current, 409, "Secret version has changed");
        check(
          body.value !== versions.get(current),
          409,
          "Secret value is unchanged",
        );
        versions.set(current + 1, body.value);
        const next = structuredClone(db);
        next.version++;
        save(next);
        return metadata();
      }
      check(false, 405, "Method not allowed");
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
        if (!signed) allow("access.update");
        else
          check(
            path === "/api/access/google",
            403,
            "Only the session preview is editable",
          );
        const user = next.users.find(
          (person) => path === "/api/access/" + person.id,
        );
        const change = edit(signed ? { id: "preview" } : actor, user, body);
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
  };
}
