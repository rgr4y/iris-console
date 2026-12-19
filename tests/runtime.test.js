import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFixture } from "./helpers/fixture.js";
import { createWorkspace } from "../server/workspace.js";
import { catalog, effective, sets, people } from "../server/policy.js";

test("the built Nitro listener works outside the repo and rejects wrong authorities", async (t) => {
  const base = await startFixture(t, 4789);
  const home = await fetch(base);
  assert.equal(home.status, 200);
  assert.match(
    home.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  const html = await home.text();
  assert.match(html, /<html[^>]*lang="en"/);
  assert.equal(
    (html.match(/<link[^>]+rel="prefetch"/g) || []).length,
    0,
    "No blocked speculative fetches",
  );
  assert.match(html, /<link[^>]+rel="modulepreload"/);
  assert.match(
    home.headers.get("content-security-policy"),
    /default-src 'none'/,
  );
  const assets = Array.from(
    html.matchAll(/(?:href|src)="(\/_nuxt\/[^"]+\.(?:css|js))"/g),
    (m) => m[1],
  );
  assert(
    assets.some((path) => path.endsWith(".js")) &&
      assets.some((path) => path.endsWith(".css")),
  );
  for (const path of new Set(assets)) {
    const asset = await fetch(base + path);
    assert.equal(asset.status, 200, path);
    assert.match(
      asset.headers.get("content-type"),
      path.endsWith("css") ? /text\/css/ : /javascript/,
    );
  }
  const health = await (await fetch(base + "/healthz")).json();
  assert.deepEqual(health, {
    ok: true,
    mode: "fixtures",
    iamMode: "fixture",
    project: "notarydash",
    region: "us-west1",
  });
  const invalid = await new Promise((resolve, reject) => {
    http
      .get(base + "/healthz", { headers: { host: "other.invalid" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
      .on("error", reject);
  });
  assert.equal(invalid, 403);
  assert.equal(
    (
      await fetch(base + "/api/session", {
        headers: {
          origin: "https://example.invalid",
          "X-Iris-Demo-Actor": "admin",
        },
      })
    ).status,
    403,
  );
  const actor = { "X-Iris-Demo-Actor": "admin" };
  const json = { "Content-Type": "application/json", ...actor };
  for (const [path, options, status] of [
    ["/api/session", {}, 401],
    ["/api/session", { headers: { "X-Iris-Demo-Actor": "google" } }, 401],
    ["/api/missing", { headers: actor }, 404],
    ["/api/access/lee", { method: "DELETE", headers: json }, 405],
    ["/api/access/lee", { method: "PATCH", body: "{}", headers: actor }, 415],
    [
      "/api/access/lee",
      { method: "PATCH", body: '{"private":"test-data",', headers: json },
      400,
    ],
    ["/api/access/lee", { method: "PATCH", body: "[]", headers: json }, 400],
    [
      "/api/access/lee",
      {
        method: "PATCH",
        body: JSON.stringify({ text: "ø".repeat(16500) }),
        headers: json,
      },
      413,
    ],
    [
      "/api/access/lee",
      {
        method: "PATCH",
        body: JSON.stringify({
          sets: [],
          grants: [],
          denies: [],
          base: ["access.update"],
        }),
        headers: { ...json, "if-match": "1" },
      },
      400,
    ],
    [
      "/api/google/logout",
      { method: "POST", headers: { ...json, origin: base }, body: "{}" },
      403,
    ],
  ]) {
    const r = await fetch(base + path, options);
    assert.equal(r.status, status, path);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const data = await r.json();
    assert.equal(data.error.code, status);
    assert(!JSON.stringify(data).includes("test-data"));
  }
  const res = await (
    await fetch(base + "/api/session", { headers: actor })
  ).json();
  assert.equal(res.version, 1);
  assert.equal(
    res.users.find((u) => u.id === "lee").base.includes("access.update"),
    false,
  );
});
test("permission sets and individual grants cannot exceed IAM or undo a deny", () => {
  const names = Object.keys(sets);
  for (const actor of people)
    for (let mask = 0; mask < 2 ** names.length; mask++) {
      const assigned = names.filter((_, bit) => mask & (1 << bit));
      const group = new Set(assigned.flatMap((name) => sets[name]));
      for (const permission of Object.keys(catalog)) {
        const person = { ...actor, sets: assigned, grants: [], denies: [] };
        const available = actor.base.includes(permission);
        assert.equal(
          effective(person).includes(permission),
          available && group.has(permission),
        );
        person.grants = [permission];
        assert.equal(effective(person).includes(permission), available);
        person.denies = [permission];
        assert.equal(effective(person).includes(permission), false);
      }
    }
});
test("the persistent fixture survives a restart in a private temporary directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "iris-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const directory = join(dir, "state");
  const url = (path) => new URL(path, "http://127.0.0.1");
  const write = createWorkspace({ directory });
  write(
    "PATCH",
    url("/api/access/alex"),
    { sets: ["Observer", "Capacity"], grants: [], denies: [] },
    "admin",
    "1",
  );
  const file = join(directory, "state.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(snapshot.version, 2);
  const read = createWorkspace({ directory });
  const alex = read("GET", url("/api/session"), {}, "alex");
  assert(alex.permissions.includes("compute.scale"));
  assert.equal(alex.audit, undefined);
  assert.equal(alex.users, undefined);
  assert.equal(
    alex.resources.some((r) => r.kind === "Secret"),
    false,
  );
  assert.equal(
    read("GET", url("/api/session"), {}, "admin").audit[0].target,
    "alex",
  );
  assert.equal(
    createWorkspace({})("GET", url("/api/session"), {}, "alex").version,
    1,
  );
});
