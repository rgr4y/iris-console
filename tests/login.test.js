import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startFixture, startBrowser, monitorPage } from "./helpers/fixture.js";
import {
  beginOAuth,
  finishOAuth,
  logout,
  oauthConfig,
  session,
} from "../server/login.js";
import { createWorkspace, initial } from "../server/workspace.js";

import { externalOrigin, publicOrigin } from "../server/origin.js";
const origin = "http://localhost:4786";

function response() {
  return {
    cookies: [],
    setHeader() {},
    appendHeader(name, value) {
      assert.equal(name, "Set-Cookie");
      this.cookies.push(value);
    },
    writeHead(status, headers) {
      Object.assign(this, { status, headers });
    },
    end() {},
  };
}

function request(url, cookie, actor = "google") {
  return {
    url,
    method: "GET",
    iris: { port: 4786, origin },
    headers: { host: "localhost:4786", cookie, "x-iris-demo-actor": actor },
  };
}

async function attempt(
  t,
  { claims = {}, tunnel = false, remember = false, previous } = {},
) {
  let authorization;
  let exchanged = 0;
  const probe = t.mock.fn(async () => {
    throw Error("Identity-only sign-in must not probe IAM");
  });
  const deps = {
    config: async () => ({ client_id: "test-client", client_secret: "fake" }),
    client: {
      generateAuthUrl(options) {
        authorization = options;
        return "https://oauth.example.invalid/authorize";
      },
      async getToken({ code, codeVerifier, redirect_uri }) {
        exchanged++;
        assert.equal(code, "test-code");
        assert.equal(redirect_uri, tunnel ? publicOrigin : origin);
        assert.equal(
          createHash("sha256").update(codeVerifier).digest("base64url"),
          authorization.code_challenge,
        );
        return { tokens: { id_token: "fake-id" } };
      },
      async verifyIdToken(options) {
        assert.deepEqual(options, {
          idToken: "fake-id",
          audience: "test-client",
        });
        return {
          getPayload: () => ({
            nonce: authorization.nonce,
            email: "tester@example.invalid",
            email_verified: true,
            ...claims,
          }),
        };
      },
    },
    probe,
  };
  const start = response();
  const login = request("/api/google/login" + (remember ? "?remember=1" : ""));
  if (previous) login.headers.cookie = previous;
  if (tunnel) login.iris.origin = publicOrigin;
  await beginOAuth(login, start, deps);
  const state = authorization.state;
  const callback = request(
    "/?code=test-code&state=" + state,
    (tunnel ? "__Host-" : "") + "iris_oauth=" + state,
  );
  if (tunnel) callback.iris.origin = publicOrigin;
  const finish = response();
  return {
    authorization,
    callback,
    finish,
    start,
    probe,
    exchanges: () => exchanged,
    complete: (req = callback) => finishOAuth(req, finish, initial, deps),
  };
}

test("OAuth config requires the localhost callback", async () => {
  const config = {
    client_id: "test",
    client_secret: "fake",
    redirect_uris: [origin],
  };
  assert.deepEqual(
    await oauthConfig(async () => JSON.stringify({ web: config })),
    config,
  );
  await assert.rejects(
    oauthConfig(async () =>
      JSON.stringify({
        web: { ...config, redirect_uris: ["http://127.0.0.1:4786"] },
      }),
    ),
    /Invalid OAuth configuration/,
  );
});

test("OAuth uses PKCE and accepts an identity token without requesting cloud access", async (t) => {
  const flow = await attempt(t);
  assert.equal(flow.start.status, 302);
  assert.equal(
    flow.start.headers.Location,
    "https://oauth.example.invalid/authorize",
  );
  assert.equal(flow.authorization.code_challenge_method, "S256");
  assert.equal(flow.authorization.access_type, "online");
  assert.deepEqual(flow.authorization.scope, ["openid", "email", "profile"]);
  assert.notEqual(flow.authorization.state, flow.authorization.nonce);
  assert.match(
    flow.start.cookies[0],
    /^iris_oauth=[\w-]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=600$/,
  );
  await flow.complete();
  assert.equal(flow.probe.mock.callCount(), 0);
  assert.equal(
    flow.finish.cookies[0],
    "iris_oauth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
  );
  assert.match(
    flow.finish.cookies[1],
    /^iris4786=[\w-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=900$/,
  );
  const req = request("/api/session", flow.finish.cookies[1].split(";")[0]);
  const signed = session(req, 4786).current;
  assert.equal(signed.db.users[0].email, "tester@example.invalid");
  const dispatch = createWorkspace({});
  const api = (path, actor = "google", method = "GET", body = {}, version) =>
    dispatch(method, new URL(path, origin), body, actor, version, signed);

  assert.throws(() => api("/api/session", "admin"), { code: 403 });
  const data = api("/api/session");
  assert.equal(data.actor, "google");
  assert.deepEqual(
    data.identities.map(({ id }) => id),
    ["google"],
  );
  assert.deepEqual(data.permissions, []);
  assert.deepEqual(data.resources, []);
  assert.equal(data.users.length, 1);
  for (const key of ["base", "sets", "grants", "denies"])
    assert.deepEqual(data.users[0][key], []);

  assert.throws(
    () =>
      api("/v2/projects/notarydash/locations/us-west1/services/notarydash-web"),
    { code: 403 },
  );
  assert.throws(
    () =>
      api(
        "/api/access/google",
        "google",
        "PATCH",
        { grants: ["compute.read"], denies: [], sets: ["Observer"] },
        String(data.version),
      ),
    { code: 400 },
  );
  assert.deepEqual(api("/api/session").permissions, []);
  const out = response();
  assert.deepEqual(logout(req, out, 4786), { ok: true });
  assert.equal(
    out.cookies[0],
    "iris4786=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
  );
  assert.equal(session(req, 4786).current, undefined);
});

test("OAuth rejects state mismatch, state replay and invalid identity", async (t) => {
  const mismatch = await attempt(t);
  const wrongCookie =
    "iris_oauth=" + "0".repeat(mismatch.authorization.state.length);
  await assert.rejects(
    mismatch.complete(request(mismatch.callback.url, wrongCookie)),
    /Invalid OAuth response/,
  );
  await assert.rejects(mismatch.complete(), /Invalid OAuth response/);
  assert.equal(mismatch.exchanges(), 0);

  const replay = await attempt(t);
  await replay.complete();
  await assert.rejects(replay.complete(), /Invalid OAuth response/);
  assert.equal(replay.exchanges(), 1);

  for (const claims of [{ nonce: "wrong" }, { email_verified: false }]) {
    const invalid = await attempt(t, { claims });
    await assert.rejects(invalid.complete(), /Invalid identity/);
    assert.equal(invalid.probe.mock.callCount(), 0);
    assert.equal(invalid.finish.cookies.length, 1);
  }
});

test("runtime requires authentication and rejects an expired OAuth cookie", async (t) => {
  // Advance the clock without running cleanup timers to exercise the API deadline.
  t.mock.timers.enable({ apis: ["Date"] });
  globalThis.defineEventHandler = (handler) => handler;
  globalThis.setResponseStatus = (event, status) => {
    event.node.res.status = status;
  };
  t.after(() => {
    delete globalThis.defineEventHandler;
    delete globalThis.setResponseStatus;
  });
  const { default: handle } = await import("../server/runtime/api.js");
  const call = async (req) => {
    const res = response();
    const body = await handle({ node: { req, res } });
    return { status: res.status ?? 200, body };
  };
  assert.equal(
    (await call(request("/api/session", undefined, "admin"))).status,
    401,
  );
  const expiredAttempt = await attempt(t);
  t.mock.timers.setTime(Date.now() + 600001);
  await assert.rejects(expiredAttempt.complete(), /Invalid OAuth response/);
  const flow = await attempt(t);
  await flow.complete();
  const cookie = flow.finish.cookies[1].split(";")[0];
  assert.equal((await call(request("/api/session", cookie))).status, 200);
  const inventory = "/api/cloud-run";
  assert.equal((await call(request(inventory))).status, 401);
  assert.equal((await call(request(inventory, cookie, "admin"))).status, 403);
  assert.equal(
    (await call(request(inventory + "?project=other", cookie))).status,
    403,
  );
  // The stored snapshot passes the same gate; no other query rides along.
  assert.equal((await call(request(inventory + "?cached=1"))).status, 401);
  assert.equal(
    (await call(request(inventory + "?cached=1", cookie, "admin"))).status,
    403,
  );
  assert.equal(
    (await call(request(inventory + "?cached=1&project=other", cookie))).status,
    403,
  );
  assert.equal(
    (await call({ ...request(inventory + "?cached=1", cookie), method: "POST" }))
      .status,
    405,
  );
  for (const header of ["x-iris-preview", "x-iris-sandbox"]) {
    const isolated = request(inventory, cookie);
    isolated.headers[header] = "isolated";
    assert.equal((await call(isolated)).status, 403);
  }
  assert.equal(
    (await call({ ...request(inventory, cookie), method: "POST" })).status,
    405,
  );
  t.mock.timers.setTime(Date.now() + 900001);
  assert.equal((await call(request(inventory, cookie))).status, 401);
  assert.equal((await call(request("/api/session", cookie))).status, 401);
  assert.equal(
    (await call(request("/api/session", cookie, "admin"))).status,
    401,
  );
  assert.deepEqual((await call(request("/api/google/status", cookie))).body, {
    signedIn: false,
    requiresLogin: true,
  });
});

test("browser shows the required Google sign-in screen before loading a session", async (t) => {
  const base = await startFixture(t, 4788);
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  const errors = monitorPage(page);
  const sessionRequests = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/session")
      sessionRequests.push(req.url());
  });
  await page.route("**/api/google/status", (route) =>
    route.fulfill({ json: { signedIn: false, requiresLogin: true } }),
  );
  await page.goto(base);
  const signIn = page.getByRole("link", { name: "Continue with Google" });
  await signIn.waitFor();
  assert.equal(await signIn.getAttribute("href"), origin + "/api/google/login");
  assert.equal(await page.locator("header").count(), 0);
  // Simulate the public origin with every request intercepted locally.
  const securePage = await browser.newPage();
  securePage.on("pageerror", (error) => errors.push(error.message));
  const secureLink = securePage.getByRole("link", {
    name: "Continue with Google",
  });
  await securePage.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, publicOrigin);
    const path = url.pathname;
    if (path === "/api/session") sessionRequests.push(path);
    if (path === "/api/google/status")
      return route.fulfill({ json: { signedIn: false, requiresLogin: true } });
    const response = await securePage.request.get(base + path);
    await route.fulfill({ response });
  });
  await securePage.goto(publicOrigin);
  const remember = securePage.getByRole("checkbox", {
    name: /Keep me signed in/,
  });
  await secureLink.waitFor({ timeout: 5000 });
  assert.equal(
    await remember.count(),
    1,
    await securePage.locator("body").innerText(),
  );
  assert.equal(
    await secureLink.getAttribute("href"),
    publicOrigin + "/api/google/login?remember=1",
  );
  await remember.click();
  assert.equal(
    await secureLink.getAttribute("href"),
    publicOrigin + "/api/google/login",
  );
  assert.deepEqual(sessionRequests, []);
  assert.deepEqual(errors, []);
});

test("the authenticated account menu signs out without falling back to an admin", async (t) => {
  const base = await startFixture(t, 4802);
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  const errors = monitorPage(page);
  let signed = true;
  const actors = [];
  await page.clock.install();
  await page.route("**/api/google/status", (route) =>
    route.fulfill({ json: { signedIn: signed, requiresLogin: true } }),
  );
  await page.route("**/api/session", (route) => {
    actors.push(route.request().headers()["x-iris-demo-actor"]);
    return route.fulfill({
      json: {
        actor: "google",
        google: true,
        expires: Date.now() + 900000,
        permissions: [],
        users: [
          {
            id: "google",
            email: "user@example.invalid",
            name: "Tester",
            base: [],
            sets: [],
            grants: [],
            denies: [],
          },
        ],
        resources: [],
        sets: {},
        catalog: {},
        identities: [],
        version: 1,
        iamMode: "fixture",
      },
    });
  });
  let refreshes = 0;
  await page.route(
    (url) => url.pathname === "/api/cloud-run" && url.search === "?cached=1",
    (route) => route.fulfill({ status: 204 }),
  );
  await page.route("**/api/cloud-run", (route) => {
    assert.equal(route.request().headers()["x-iris-demo-actor"], "google");
    return route.fulfill({
      json: {
        configured: true,
        project: "sample-project",
        checkedAt: new Date().toISOString(),
        regions: [
          {
            region: "us-west1",
            workers: [
              {
                name: "scheduler",
                status: "Ready",
                details: { "Configured instances": 0 },
              },
              {
                name: "failed-pool",
                status: "Failed",
                details: { "Configured instances": 0 },
              },
              { name: "unknown-size", status: "Ready" },
              {
                name: "queue-pool",
                status: "Ready",
                details: { "Configured instances": 2 },
                json: { name: "queue-pool" },
              },
            ],
            ...(refreshes
              ? {
                  builds: [
                    {
                      name: "build-0123456789-abcdef",
                      status: "SUCCESS",
                      details: { Steps: 4 },
                      json: { status: "SUCCESS" },
                    },
                  ],
                }
              : { buildError: "Build history unavailable" }),
            services: [
              {
                name: "newly-discovered",
                revision: "newly-discovered-00001",
                details: { Memory: "512Mi" },
                json: { name: "newly-discovered" },
                status: "Ready",
                instances: refreshes++ ? 0 : 4,
                sampledAt: new Date().toISOString(),
              },
            ],
          },
        ],
      },
    });
  });
  await page.route("**/api/google/logout", (route) => {
    assert.equal(route.request().method(), "POST");
    assert.equal(route.request().headers()["x-iris-login"], "explicit");
    signed = false;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(base);
  await page.getByText("newly-discovered", { exact: true }).waitFor();
  await page.getByText("4 instances", { exact: true }).waitFor();
  await page.getByText("Build history unavailable").waitFor();
  for (const [name, status] of [
    ["scheduler", "Warning"],
    ["queue-pool", "Ready"],
    ["failed-pool", "Failed"],
    ["unknown-size", "Ready"],
  ]) {
    const row = page.getByRole("button", { name: new RegExp(name) });
    assert.equal(await row.getByText(status, { exact: true }).count(), 1);
  }
  await page.getByRole("button", { name: /scheduler/ }).click();
  const worker = page.getByRole("dialog");
  await worker.getByText("No worker instances are configured").waitFor();
  await worker.getByText("Ready", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await worker.waitFor({ state: "hidden" });
  const dialog = page.getByRole("dialog");
  for (const [name, detail] of [
    ["newly-discovered", "512Mi"],
    ["queue-pool", "Configured instances"],
  ]) {
    const trigger = page.getByRole("button", { name: new RegExp(name) });
    await trigger.click();
    await dialog.getByText(detail, { exact: true }).waitFor();
    const json = dialog.getByRole("button", { name: "Resource JSON" });
    assert.equal((await json.innerText()).trim(), "{}");
    assert.ok(await json.locator('[class*="heroicons:chevron-down"]').isVisible());
    await json.click();
    await dialog.locator("pre").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  await page.getByRole("button", { name: "Refresh inventory" }).click();
  await page.getByText("0 instances", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 800 });
  const build = page.getByRole("button", { name: /build-0123456789/ });
  await build.waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  await build.click();
  await dialog.getByText("Steps", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1280, height: 900 });
  const account = page.getByRole("button", { name: "Account", exact: true });
  await account.click();
  const out = page.getByRole("menuitem", { name: "Sign out", exact: true });
  await out.waitFor();
  assert.equal(
    await page
      .getByText(/Continue with Google|Sign in with Google|Return to demo/)
      .count(),
    0,
  );
  assert.equal(await page.getByLabel("Demo identity").count(), 0);
  await out.click();
  const wall = page.getByRole("link", { name: "Continue with Google" });
  await wall.waitFor();
  await page.reload();
  await wall.waitFor();
  assert.equal(await page.locator("header").count(), 0);
  signed = true;
  await page.reload();
  await account.waitFor();
  await page.clock.fastForward(16 * 60 * 1000);
  await wall.waitFor();
  assert.deepEqual(actors, ["google", "google"]);
  assert.deepEqual(errors, []);
});

test("tunnel enforces exact HTTPS origin and binds both cookies to it", async (t) => {
  const host = "iris.notarydash.com";
  const req = {
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host, "x-forwarded-proto": "https" },
  };
  assert.equal(externalOrigin(req, 4786, true), publicOrigin);
  assert.equal(externalOrigin(req, 4786, false), null);
  assert.equal(
    externalOrigin(
      { ...req, socket: { remoteAddress: "10.5.0.1" } },
      4786,
      true,
    ),
    null,
  );
  assert.equal(externalOrigin({ ...req, headers: { host } }, 4786, true), null);
  assert.equal(
    externalOrigin(
      { ...req, headers: { ...req.headers, host: "wrong.example" } },
      4786,
      true,
    ),
    null,
  );
  const flow = await attempt(t, { tunnel: true });
  assert.match(
    flow.start.cookies[0],
    /^__Host-iris_oauth=.*; Secure; HttpOnly; SameSite=Lax; Path=\//,
  );
  await flow.complete();
  const cookie = flow.finish.cookies[1];
  assert.match(
    cookie,
    /^__Host-iris4786=.*; Secure; HttpOnly; SameSite=Strict; Path=\//,
  );
  const google = request("/api/session", cookie.split(";")[0]);
  google.iris.origin = publicOrigin;
  assert(session(google, 4786).current);
  google.iris.origin = origin;
  google.headers.cookie = google.headers.cookie.replace("__Host-", "");
  assert.equal(session(google, 4786).current, undefined);
  const other = await attempt(t, { tunnel: true });
  other.callback.iris.origin = origin;
  other.callback.headers.cookie = other.callback.headers.cookie.replace(
    "__Host-",
    "",
  );
  await assert.rejects(other.complete(), /Invalid OAuth response/);
  assert.equal(other.exchanges(), 0);
});

test("remembered HTTPS identity survives a fresh module, expires and is revoked on logout", async (t) => {
  const fs = await import("node:fs");
  const home = fs.mkdtempSync("/tmp/iris-remember-");
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["Date"] });
  const login = async () => {
    const flow = await attempt(t, {
      tunnel: true,
      remember: true,
      claims: { picture: "https://lh3.googleusercontent.com/a/test" },
    });
    await flow.complete();
    const header = flow.finish.cookies[1];
    assert.match(header, /Max-Age=604800/);
    assert.match(header, /Secure; HttpOnly; SameSite=Strict/);
    const req = request("/api/session", header.split(";")[0]);
    req.iris.origin = publicOrigin;
    return req;
  };
  const req = await login();
  const original = session(req, 4786).current;
  original.db.users[0].grants.push("fake");
  const fresh = await import("../server/login.js?restart");
  t.mock.timers.setTime(Date.now() + 901000);
  const restored = fresh.session(req, 4786).current;
  assert.equal(restored.db.users[0].email, original.db.users[0].email);
  assert.deepEqual(restored.db.users[0].grants, []);
  assert.equal(
    restored.account.picture,
    "https://lh3.googleusercontent.com/a/test",
  );
  assert.equal(
    fresh.session(request("/", req.headers.cookie.replace("__Host-", "")), 4786)
      .current,
    undefined,
  );
  fresh.logout(req, response(), 4786);
  assert.equal(session(req, 4786).current, undefined);
  const prior = await login();
  const replacement = await attempt(t, {
    tunnel: true,
    previous: prior.headers.cookie,
  });
  await replacement.complete();
  assert.match(replacement.finish.cookies[1], /Max-Age=900$/);
  assert.equal(fresh.session(prior, 4786).current, undefined);
  const expired = await login();
  t.mock.timers.setTime(Date.now() + 604801000);
  assert.equal(fresh.session(expired, 4786).current, undefined);
});

test("Account uses the Google photo and falls back to initials on image failure", async (t) => {
  const base = await startFixture(t, 4817);
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const picture = "https://lh3.googleusercontent.com/a/test";
  let fail = false;
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.href === picture)
      return fail
        ? route.abort()
        : route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16"/></svg>',
          });
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/google/status")
      return route.fulfill({ json: { signedIn: true, requiresLogin: true } });
    if (url.pathname === "/api/session")
      return route.fulfill({
        json: {
          actor: "google",
          google: true,
          expires: Date.now() + 900000,
          account: {
            name: "Test User",
            email: "test@example.invalid",
            picture,
          },
          identities: [],
          resources: [],
          permissions: [],
          version: 1,
          iamMode: "fixture",
        },
      });
    if (url.pathname === "/api/cloud-run")
      return route.fulfill({ json: { configured: false } });
    return route.continue();
  });
  await page.goto(base);
  const account = page.getByRole("button", { name: "Account", exact: true });
  await account.locator("img").waitFor();
  assert.equal(await account.locator("img").getAttribute("src"), picture);
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="Account"] img')?.naturalWidth >
      0,
  );
  fail = true;
  await page.reload();
  await account.getByText("TU", { exact: true }).waitFor();
  await account.click();
  await page.getByRole("menu").getByText("test@example.invalid").waitFor();
});
test("profile URLs outside the Google image origin are ignored", async (t) => {
  const flow = await attempt(t, {
    claims: { picture: "https://lh3.googleusercontent.com.invalid/a/test" },
  });
  await flow.complete();
  const req = request("/api/session", flow.finish.cookies[1].split(";")[0]);
  assert.equal(session(req, 4786).current.account.picture, undefined);
});
