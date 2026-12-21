import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { externalOrigin, publicOrigin, localOrigin } from "../server/origin.js";
import { startBrowser, monitorPage } from "./helpers/fixture.js";

test("built Nitro serves the HTTPS callback, access preview and logout with isolated Google doubles", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "iris-auth-test-"));
  const old = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = old;
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, ".config/iris-console"), { recursive: true });
  writeFileSync(
    join(home, ".config/iris-console/oauth.json"),
    JSON.stringify({
      web: {
        client_id: "fake",
        client_secret: "test-only",
        redirect_uris: [publicOrigin, localOrigin],
      },
    }),
  );
  const runtime = new URL("../.output/server/index.mjs", import.meta.url);
  const { OAuth2Client } = createRequire(runtime)("google-auth-library");
  let nonce;
  t.mock.method(OAuth2Client.prototype, "getToken", async (opt) => {
    assert.equal(opt.redirect_uri, publicOrigin);
    assert.ok(opt.codeVerifier);
    return { tokens: { id_token: "fake" } };
  });
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => ({
      email: "dev@example.invalid",
      email_verified: true,
      nonce,
    }),
  }));
  const externalFetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Identity-only sign-in must not contact IAM");
  });
  const { listener } = await import(runtime.href);
  const server = createServer((req, res) => {
    req.iris = { port: 4786, origin: externalOrigin(req, 4786, true) };
    return listener(req, res);
  });
  server.listen(49196, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const call = (
    path,
    cookie = "",
    method = "GET",
    extraHeaders = {},
    body = undefined,
  ) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path,
          method,
          headers: {
            host: "iris.notarydash.com",
            origin: publicOrigin,
            "x-forwarded-proto": "https",
            "x-iris-demo-actor": "google",
            ...(path.startsWith("/api/google/")
              ? { "x-iris-login": "explicit" }
              : {}),
            cookie,
            ...extraHeaders,
          },
        },
        (res) => {
          let body = "";
          res.on("data", (b) => (body += b));
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, body }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const start = await call("/api/google/login");
  assert.equal(start.status, 302);
  const url = new URL(start.headers.location);
  assert.equal(url.searchParams.get("redirect_uri"), publicOrigin);
  assert.deepEqual(url.searchParams.get("scope")?.split(" "), [
    "openid",
    "email",
    "profile",
  ]);
  nonce = url.searchParams.get("nonce");
  assert.ok(nonce);
  const callback = await call(
    "/?code=mock&state=" + url.searchParams.get("state"),
    start.headers["set-cookie"][0].split(";")[0],
  );
  assert.equal(callback.headers.location, "/");
  const cookie = callback.headers["set-cookie"]
    .find((x) => x.startsWith("__Host-iris4786="))
    .split(";")[0];
  const data = await call("/api/session", cookie);
  assert.equal(data.status, 200);
  const identity = JSON.parse(data.body);
  assert.equal(identity.actor, "google");
  assert.deepEqual(
    identity.identities.map(({ id }) => id),
    ["google"],
  );
  assert.deepEqual(identity.permissions, []);
  assert.deepEqual(identity.resources, []);
  assert.equal(identity.users.length, 1);
  for (const key of ["base", "sets", "grants", "denies"])
    assert.deepEqual(identity.users[0][key], []);
  assert.equal(externalFetch.mock.callCount(), 0);
  assert.equal(
    (
      await call("/api/session", cookie, "GET", {
        "x-iris-demo-actor": "admin",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "/v2/projects/notarydash/locations/us-west1/services/notarydash-web",
        cookie,
      )
    ).status,
    403,
  );
  const previousFlag = process.env.IRIS_LIVE_JOBS;
  try {
    process.env.IRIS_LIVE_JOBS = "1";
    const route = "/api/live-jobs";
    assert.equal((await call(route)).status, 401);
    for (const extra of [
      {},
      { "x-iris-preview": "isolated" },
      { "x-iris-sandbox": "isolated" },
    ])
      assert.equal((await call(route, cookie, "GET", extra)).status, 403);
    assert.equal(externalFetch.mock.callCount(), 0);
  } finally {
    if (previousFlag === undefined) delete process.env.IRIS_LIVE_JOBS;
    else process.env.IRIS_LIVE_JOBS = previousFlag;
  }
  const labPath = "/api/lab?role=admin&scope=ac-dev";
  const labHeaders = { "x-iris-sandbox": "isolated" };
  assert.equal((await call(labPath, "", "GET", labHeaders)).status, 401);
  assert.equal((await call(labPath, cookie)).status, 403);
  const lab = await call(labPath, cookie, "GET", labHeaders);
  assert.equal(lab.status, 200);
  const snapshot = JSON.parse(lab.body);
  assert.equal(snapshot.role, "admin");
  assert.equal(snapshot.scope.project, "acme-labs");
  assert.ok(snapshot.views.find(({ id }) => id === "applications"));
  console.log(
    "Checked explicit sandbox access with the simulated Google session",
  );

  const qaHeaders = { "x-iris-preview": "isolated" };
  for (const actor of ["admin", "alex", "sam", "lee"]) {
    const headers = { ...qaHeaders, "x-iris-demo-actor": actor };
    assert.equal((await call("/api/session", "", "GET", headers)).status, 401);
    const qa = await call("/api/session", cookie, "GET", headers);
    assert.equal(qa.status, 200, qa.body);
    const session = JSON.parse(qa.body);
    assert.equal(session.actor, actor);
    assert.equal(session.preview, true);
    assert.equal(session.iamMode, "fixture");
    assert.equal(session.expires, identity.expires);
    assert.ok(!session.google);
    assert.ok(!session.identities.some(({ id }) => id === "google"));
  }
  for (const headers of [
    { "x-iris-preview": "isolated", "x-iris-demo-actor": "google" },
    { "x-iris-preview": "invalid", "x-iris-demo-actor": "admin" },
    {
      "x-iris-preview": "isolated",
      "x-iris-demo-actor": "admin",
      "x-iris-sandbox": "isolated",
    },
  ])
    assert.equal(
      (await call("/api/session", cookie, "GET", headers)).status,
      403,
    );
  console.log("Checked isolated QA identities and rejected spoofed headers");

  const secondStart = await call("/api/google/login");
  const secondUrl = new URL(secondStart.headers.location);
  nonce = secondUrl.searchParams.get("nonce");
  const secondCallback = await call(
    "/?code=mock&state=" + secondUrl.searchParams.get("state"),
    secondStart.headers["set-cookie"][0].split(";")[0],
  );
  const secondCookie = secondCallback.headers["set-cookie"]
    .find((value) => value.startsWith("__Host-iris4786="))
    .split(";")[0];
  const adminHeaders = {
    ...qaHeaders,
    "x-iris-demo-actor": "admin",
    "content-type": "application/json",
    "if-match": "1",
  };
  const beforeSecond = await call(
    "/api/session",
    secondCookie,
    "GET",
    adminHeaders,
  );
  const change = await call(
    "/api/access/alex",
    cookie,
    "PATCH",
    adminHeaders,
    JSON.stringify({
      sets: ["Observer", "Capacity", "Maintenance"],
      grants: [],
      denies: ["compute.scale"],
    }),
  );
  assert.equal(change.status, 200, change.body);
  assert.equal(
    (await call("/api/session", secondCookie, "GET", adminHeaders)).body,
    beforeSecond.body,
  );
  assert.deepEqual(
    JSON.parse((await call("/api/session", cookie)).body),
    identity,
  );
  console.log("Checked a QA write stays isolated between signed-in sessions");

  const secret = "/api/secrets/notarydash-prod-dotenv";
  const syntheticValue = "  IRIS_QA_SYNTHETIC=first-session-only  \n";
  const secretWrite = JSON.stringify({
    baseVersion: 26,
    value: syntheticValue,
    confirm: true,
  });
  const secretHeaders = {
    ...adminHeaders,
    "if-match": String(
      JSON.parse((await call("/api/session", cookie, "GET", adminHeaders)).body)
        .version,
    ),
  };
  assert.equal((await call(secret, cookie)).status, 403);
  assert.equal((await call(secret, "", "GET", secretHeaders)).status, 401);
  const firstSecret = await call(secret, cookie, "GET", secretHeaders);
  const otherSecret = await call(secret, secondCookie, "GET", secretHeaders);
  assert.equal(firstSecret.status, 200);
  assert.equal(otherSecret.status, 200);
  assert.equal(firstSecret.body, otherSecret.body);
  const createdSecret = await call(
    secret + "/versions",
    cookie,
    "POST",
    secretHeaders,
    secretWrite,
  );
  assert.equal(createdSecret.status, 200);
  assert.equal(JSON.parse(createdSecret.body).version, 27);
  assert.equal(createdSecret.body.includes("IRIS_QA_SYNTHETIC"), false);
  const readNewSecret = (sessionCookie) =>
    call(
      secret + "/reveal",
      sessionCookie,
      "POST",
      secretHeaders,
      JSON.stringify({ version: 27 }),
    );
  const createdValue = await readNewSecret(cookie);
  assert.equal(createdValue.status, 200);
  assert.equal(JSON.parse(createdValue.body).value, syntheticValue);
  assert.equal((await readNewSecret(secondCookie)).status, 404);
  assert.equal(
    (await call(secret, secondCookie, "GET", secretHeaders)).body,
    otherSecret.body,
  );
  assert.deepEqual(
    JSON.parse((await call("/api/session", cookie)).body),
    identity,
  );
  console.log(
    "Checked secret version creation stays inside its signed-in QA session",
  );

  let browserCookie = cookie;
  const browserServer = createServer((req, res) => {
    req.headers.host = new URL(publicOrigin).host;
    if (req.headers.origin) req.headers.origin = publicOrigin;
    req.headers["x-forwarded-proto"] = "https";
    req.headers.cookie = browserCookie;
    req.iris = { port: 4786, origin: externalOrigin(req, 4786, true) };
    return listener(req, res);
  });
  browserServer.listen(49197, "127.0.0.1");
  await once(browserServer, "listening");
  t.after(() => browserServer.close());
  const browser = await startBrowser(t);
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
  });
  const errors = monitorPage(page);
  const base = "http://127.0.0.1:49197";
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === base
      ? route.continue()
      : route.abort(),
  );
  let submissions = 0;
  const history = [];
  // The run moves submitted -> running -> failed across status polls.
  const transitions = ["running", "failed"];
  await page.route("**/api/live-jobs**", async (route) => {
    const request = route.request();
    const suffix = new URL(request.url()).pathname.replace(
      "/api/live-jobs",
      "",
    );
    if (suffix)
      assert.equal(request.headers()["x-iris-job-action"], "explicit");
    if (suffix === "/execute") {
      assert.equal(request.postDataJSON().token, "review-ticket");
      submissions++;
      history.push({
        id: "run-1",
        actor: "operator@example.invalid",
        job: "notarydash-migrate",
        state: "submitted",
        hasOperation: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    if (suffix === "/status") {
      assert.equal(request.postDataJSON().id, "run-1");
      const state = transitions.shift() ?? "failed";
      Object.assign(history[0], {
        state,
        updatedAt: Date.now(),
        execution:
          "projects/notarydash/locations/us-west1/jobs/notarydash-migrate/executions/notarydash-migrate-abc12",
      });
    }
    await route.fulfill({
      json:
        suffix === "/review"
          ? { token: "review-ticket" }
          : suffix === "/execute" || suffix === "/status"
            ? history[0]
            : {
                checkedAt: Date.now(),
                jobs: [
                  {
                    id: "notarydash-migrate",
                    allowed: true,
                    latest: {
                      execution:
                        "projects/notarydash/locations/us-west1/jobs/notarydash-migrate/executions/notarydash-migrate-old01",
                      state: "succeeded",
                      createdAt: "2026-12-20T18:00:00Z",
                      completedAt: "2026-12-20T18:02:00Z",
                    },
                  },
                  { id: "notarydash-artisan-down", allowed: false, latest: null },
                ],
                history,
              },
    });
  });
  const checkedAt = new Date().toISOString();
  await page.route("**/api/cloud-run**", (route) =>
    route.fulfill({
      json: {
        configured: true,
        project: "notarydash",
        checkedAt,
        regions: [
          {
            region: "us-west1",
            services: [{ name: "notarydash-api", status: "Ready" }],
            workers: [],
            builds: [],
          },
        ],
      },
    }),
  );
  await page.route("**/api/builds**", (route) =>
    route.fulfill({
      json: {
        checkedAt,
        fresh: true,
        groups: [
          {
            region: "us-west1",
            triggers: [],
            builds: [
              { id: "b-111111111", status: "SUCCESS", created: checkedAt, repo: "first", steps: [], images: [], targets: [] },
              { id: "b-222222222", status: "SUCCESS", created: "2026-01-01T00:00:00Z", repo: "second", steps: [], images: [], targets: [] },
            ],
          },
        ],
      },
    }),
  );
  // Live listing: no values; the review fetches them for one request.
  const liveRequest = {
    id: "req-1",
    kind: "update",
    secret: "APP_FLAG",
    tier: "config",
    baseVersion: 3,
    services: [],
    reason: "Route test",
    requester: "someone@example.invalid",
    status: "pending",
    created: checkedAt,
    expires: checkedAt,
    notified: "nobody",
  };
  let valueFetches = 0;
  await page.route("**/api/secret-requests**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/secret-requests/req-1") {
      valueFetches++;
      return route.fulfill({
        json: { ...liveRequest, values: { current: "old-value", proposed: "new-value" } },
      });
    }
    return route.fulfill({
      json: {
        live: true,
        me: "dev@example.invalid",
        requests: [liveRequest],
        secrets: [],
        targets: [],
        approver: true,
      },
    });
  });
  await page.goto(base);
  const banner = page.getByRole("banner");
  const nav = page.getByRole("navigation", { name: "Workspace" });
  const devButton = banner.getByRole("button", { name: "Dev", exact: true });
  const devMenu = page
    .getByRole("dialog")
    .filter({ hasText: "Nothing here touches Google Cloud" });
  async function openDev() {
    if (!(await devMenu.isVisible())) await devButton.click();
    await devMenu.waitFor();
  }
  async function closeDev() {
    if (!(await devMenu.isVisible())) return;
    await devButton.click();
    await devMenu.waitFor({ state: "hidden" });
  }
  // A CSS query, so an open drawer (which hides the page from roles) can still be checked.
  const crumbs = async () =>
    (await page.locator('nav[aria-label="breadcrumb" i] [data-slot="link"]').allInnerTexts()).map(
      (text) => text.trim(),
    );
  const heading = page.locator("main h1");
  // Live Google session: only real resources in the sidebar, nothing simulated outside Dev.
  await nav.locator('a[href="#overview"]').first().waitFor();
  assert.deepEqual(
    await nav.locator("a[href^='#']").evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")),
    ),
    ["#overview", "#requests", "#jobs", "#builds", "#admin"],
  );
  for (const name of ["Open sandbox", "Open QA as Admin", "Exit QA"])
    assert.equal(await page.getByText(name, { exact: true }).count(), 0, name);
  for (const label of ["Simulation role", "Demo identity"])
    assert.equal(await page.getByLabel(label).count(), 0, label);
  for (const text of ["Google sign-in", "Simulation"])
    assert.equal(await banner.getByText(text, { exact: true }).count(), 0, text);
  assert.deepEqual(await crumbs(), ["Workspace", "Overview"]);
  // Every live route and drilled-in item survives a hard refresh.
  const drawer = page.getByRole("dialog", { name: "notarydash-api" });
  await page.getByRole("button", { name: /notarydash-api/ }).click();
  await drawer.waitFor();
  assert.equal(new URL(page.url()).hash, "#overview/us-west1/services/notarydash-api");
  await page.reload();
  await drawer.waitFor();
  assert.deepEqual(await crumbs(), [
    "Workspace",
    "Overview",
    "us-west1/services/notarydash-api",
  ]);
  await page.goBack();
  await drawer.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).hash, "");
  for (const [hash, title, ready] of [
    ["requests", "Requests", page.getByText("APP_FLAG").first()],
    ["requests/req-1", "Requests", page.getByRole("dialog", { name: "Review change request" }).getByText("new-value")],
    ["jobs", "Jobs", page.getByRole("button", { name: "Execute notarydash-migrate", exact: true })],
    ["builds", "Builds", page.getByRole("button", { name: /b-111111/, pressed: true })],
    ["builds/us-west1/b-222222222", "Builds", page.getByRole("button", { name: /b-222222/, pressed: true })],
    ["admin", "Settings", heading.getByText("Settings")],
  ]) {
    await page.goto(base + "/#" + hash);
    await ready.waitFor();
    await page.reload();
    await ready.waitFor();
    assert.equal(new URL(page.url()).hash, "#" + hash, hash);
    assert.equal((await heading.innerText()).trim(), title, hash);
    const trail = await crumbs();
    assert.deepEqual(trail.slice(0, 2), ["Workspace", title], hash);
    assert.equal(trail.length, hash.includes("/") ? 3 : 2, hash);
  }
  // Reopening #requests/<id> goes through review(), which loads the values.
  assert.ok(valueFetches >= 2, "values fetched on open and after reload");
  assert.equal(await page.getByText("Values unavailable.").count(), 0);
  // Back/forward walk between drilled-in builds.
  await page.goto(base + "/#builds/us-west1/b-222222222");
  await page.getByRole("button", { name: /b-111111/ }).click();
  assert.equal(new URL(page.url()).hash, "#builds/us-west1/b-111111111");
  await page.goBack();
  await page.getByRole("button", { name: /b-222222/, pressed: true }).waitFor();
  // Sandbox-only routes are not reachable from a live session.
  await page.goto(base + "/#monitoring");
  await page.waitForURL(base + "/#overview");
  await nav.locator('a[href="#jobs"]').first().click();
  // List: every job with its last execution (zoned time) and an Execute button.
  const lastMigrate = page.getByTestId("last-notarydash-migrate");
  await lastMigrate.getByText("notarydash-migrate-old01").waitFor();
  assert.match(await lastMigrate.innerText(), /succeeded/i);
  assert.match(
    await lastMigrate.innerText(),
    /:\d{2}( [AP]M)? (UTC|GMT[+-]?\d*|[A-Z]{3,5})\b/,
  );
  const migrate = page.getByRole("button", {
    name: "Execute notarydash-migrate",
    exact: true,
  });
  await migrate.click();
  const confirmJob = page.getByRole("dialog", {
    name: "Confirm production job",
  });
  await confirmJob.getByText("notarydash-migrate", { exact: true }).waitFor();
  await confirmJob.getByText(/Runs immediately in production/).waitFor();
  await confirmJob.getByRole("button", { name: "Cancel" }).click();
  assert.equal(submissions, 0);
  // Permission denial: no grant means a disabled Execute and a visible reason.
  assert.equal(
    await page
      .getByRole("button", { name: "Execute notarydash-artisan-down" })
      .isDisabled(),
    true,
  );
  await page.getByText("No run access for this job.").first().waitFor();
  await migrate.click();
  const confirmRun = confirmJob.getByRole("button", {
    name: "Execute notarydash-migrate",
  });
  // No double-submit: the confirm button goes away with the first click.
  await confirmRun.click();
  const active = page.getByTestId("active-run");
  await active.getByText("notarydash-migrate: failed").waitFor({ timeout: 30000 });
  await active.getByText(/The execution failed/).waitFor();
  await active
    .getByRole("link", { name: /notarydash-migrate-abc12/ })
    .waitFor();
  await page.getByRole("cell", { name: "operator@example.invalid" }).waitFor();
  assert.equal(submissions, 1);

  await nav.locator('a[href="#overview"]').first().click();
  const account = banner.getByRole("button", { name: "Account", exact: true });
  const qaRole = devMenu.getByRole("combobox", {
    name: "Simulation role",
    exact: true,
  });
  const menu = page.getByRole("menu");
  const overviewSandbox = devMenu.getByRole("link", {
    name: "Open sandbox",
    exact: true,
  });
  const enterQa = devMenu.getByRole("button", {
    name: "Open QA as Admin",
    exact: true,
  });
  const exitQa = devMenu.getByRole("button", { name: "Exit QA", exact: true });
  const screenshotDir = process.env.IRIS_TEST_HEADER_SCREENSHOTS;
  const capture = async (name) => {
    if (screenshotDir) {
      await page.screenshot({
        path: join(screenshotDir, name + ".png"),
        animations: "disabled",
      });
    }
  };
  async function verifyOverviewEntry() {
    await openDev();
    await enterQa.waitFor();
    await overviewSandbox.waitFor();
    assert.equal(
      await page
        .getByRole("link", { name: "Open sandbox", exact: true })
        .count(),
      1,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Open QA as Admin", exact: true })
        .count(),
      1,
    );
    assert.equal(
      await page.getByRole("button", { name: /Open full console/ }).count(),
      0,
    );
  }
  async function verifyHeadingFocus() {
    await page.locator("main h1:focus").waitFor();
  }
  await verifyOverviewEntry();
  await overviewSandbox.click();
  const signedSandboxRole = page
    .getByRole("dialog", { name: "Sandbox" })
    .getByRole("combobox", {
    name: "Simulation role",
    exact: true,
  });
  await signedSandboxRole.getByText("Choose a role", { exact: true }).waitFor();
  assert.equal(await exitQa.count(), 0);
  await openDev();
  await devMenu
    .getByRole("link", { name: "Leave sandbox", exact: true })
    .click();
  await verifyOverviewEntry();
  await enterQa.click();
  await verifyHeadingFocus();
  // QA survives a hard refresh on its own route.
  await nav.locator('a[href="#access"]').first().click();
  await page.reload();
  await heading.getByText("Access").waitFor();
  assert.equal(new URL(page.url()).hash, "#access");
  assert.deepEqual(await crumbs(), ["Workspace", "Access"]);
  await openDev();
  await exitQa.waitFor();
  await closeDev();
  await nav.locator('a[href="#overview"]').first().click();
  for (const [hash, name] of Object.entries({
    overview: "Overview",
    services: "Services",
    monitoring: "Monitoring",
    releases: "Releases",
    logs: "Logs",
    storage: "Inventory",
    access: "Access",
    audit: "Audit",
  })) {
    const link = page
      .getByRole("navigation", { name: "Workspace" })
      .locator('a[href="#' + hash + '"]')
      .first();
    await link.waitFor();
    assert.ok(await link.isVisible(), name);
  }
  // QA has an account menu, so Profile opens from the name in it.
  assert.equal(
    await page
      .getByRole("navigation", { name: "Workspace" })
      .locator('a[href="#settings"]')
      .count(),
    0,
  );
  await page.getByRole("button", { name: "Account" }).click();
  await page.locator('[role="menu"] a[href="#settings"]').click();
  await page.getByRole("button", { name: "Check fixture permissions" }).click();
  await page
    .getByRole("status")
    .getByText("Granted", { exact: true })
    .first()
    .waitFor();
  const openSandbox = overviewSandbox;
  const leaveSandbox = devMenu.getByRole("link", {
    name: "Leave sandbox",
    exact: true,
  });
  const sandboxRole = page
    .getByRole("dialog", { name: "Sandbox" })
    .getByRole("combobox", {
    name: "Simulation role",
    exact: true,
  });
  async function verifyLabels(width, labels) {
    for (const label of labels) {
      assert.ok(await label.isVisible(), `Header label missing at ${width}px`);
      const fullyVisible = await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        const container =
          element.closest('button, a, [role="menuitem"]') ?? element;
        const boxes = [element, container].map((node) =>
          node.getBoundingClientRect(),
        );
        const style = getComputedStyle(element);
        return (
          text.width > 0 &&
          boxes.every(
            (box) => text.left >= box.left && text.right <= box.right,
          ) &&
          text.left >= 0 &&
          text.right <= innerWidth &&
          style.color !== "rgba(0, 0, 0, 0)" &&
          style.visibility === "visible" &&
          Number(style.opacity) > 0
        );
      });
      assert.ok(
        fullyVisible,
        `Header label clipped at ${width}px: ${await label.innerText()}`,
      );
    }
  }
  for (const width of [1400, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1400 ? 900 : 844 });
    if (width !== 1400) {
      const login = await call("/api/google/login");
      const url = new URL(login.headers.location);
      nonce = url.searchParams.get("nonce");
      const signed = await call(
        "/?code=mock&state=" + url.searchParams.get("state"),
        login.headers["set-cookie"][0].split(";")[0],
      );
      browserCookie = signed.headers["set-cookie"]
        .find((value) => value.startsWith("__Host-iris4786="))
        .split(";")[0];
      await page.goto(base);
      await openDev();
      await enterQa.click();
    }
    const originalSession = await call("/api/session", browserCookie);
    assert.equal(originalSession.status, 200);
    const qaAdmin = await call(
      "/api/session",
      browserCookie,
      "GET",
      adminHeaders,
    );
    assert.equal(qaAdmin.status, 200);
    await openDev();
    await qaRole.click();
    await page.getByRole("option", { name: /Alex/ }).click();
    await openDev();
    await qaRole.filter({ hasText: /Alex/ }).waitFor();

    for (const direct of [false, true]) {
      if (direct) {
        await page.evaluate(() => {
          location.hash = "sandbox";
        });
      } else {
        await openDev();
        await openSandbox.click();
      }
      await sandboxRole.waitFor();
      assert.equal(await qaRole.count(), 0);
      assert.equal(
        await page
          .getByRole("combobox", { name: "Simulation role", exact: true })
          .count(),
        1,
      );
      await sandboxRole.click();
      await page.getByRole("option", { name: "Operator", exact: true }).click();
      await sandboxRole.filter({ hasText: "Operator" }).waitFor();
      await openDev();
      await verifyLabels(width, [
        leaveSandbox,
        banner.getByText("Iris", { exact: true }),
        exitQa,
      ]);
      await leaveSandbox.click();
      await openDev();
      await qaRole.filter({ hasText: /Alex/ }).waitFor();
    }

    const qaDeveloper = await call("/api/session", browserCookie, "GET", {
      ...qaHeaders,
      "x-iris-demo-actor": "alex",
    });
    assert.equal(qaDeveloper.status, 200);
    assert.equal(JSON.parse(qaDeveloper.body).actor, "alex");
    assert.ok(
      JSON.parse(qaDeveloper.body).permissions.length <
        JSON.parse(qaAdmin.body).permissions.length,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    assert.equal(
      await page
        .getByRole("link", { name: "Open sandbox", exact: true })
        .count(),
      1,
    );
    assert.equal(await devMenu.getByText(/Alex/).count(), 1);
    const qaRoleLabel = devMenu.getByText("Alex · Developer", { exact: true });
    await verifyLabels(width, [
      banner.getByText("Iris", { exact: true }),
      qaRoleLabel,
      openSandbox,
      exitQa,
    ]);
    await closeDev();
    assert.equal(
      await page
        .getByRole("menuitem", { name: "Sign out", exact: true })
        .count(),
      0,
    );
    const controls = [
      banner.getByRole("link", { name: "Iris overview" }),
      devButton,
      account,
      banner.getByRole("button", { name: "Refresh", exact: true }),
    ];
    const boxes = await Promise.all(
      controls.map((control) => control.boundingBox()),
    );
    for (const box of boxes) {
      assert.ok(box && box.width > 0 && box.height > 0);
      assert.ok(box.x >= 0 && box.x + box.width <= width);
    }
    const hitTests = await Promise.all(
      controls.map((control) =>
        control.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        }),
      ),
    );
    assert.ok(hitTests.every(Boolean), `Header control obscured at ${width}px`);
    const centers = boxes.map(({ y, height }) => y + height / 2);
    if (width === 1400) {
      assert.ok(
        Math.max(...centers) - Math.min(...centers) <= 6,
        "Desktop header controls share one row",
      );
    }
    await capture("iris-qa-header-" + width);

    await account.focus();
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await menu
      .getByRole("menuitem", { name: "Sign out", exact: true })
      .waitFor();
    await verifyLabels(width, [menu.getByText("Sign out", { exact: true })]);
    await menu.getByText("dev@example.invalid", { exact: true }).waitFor();
    for (const label of ["Interface sounds", "Dark mode"]) {
      const toggle = menu.getByRole("menuitemcheckbox", { name: label });
      const before = await toggle.getAttribute("aria-checked");
      await toggle.click();
      assert.notEqual(await toggle.getAttribute("aria-checked"), before);
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-checked"), before);
    }
    await capture("iris-qa-account-menu-" + width);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.ok(await account.evaluate((el) => el === document.activeElement));

    await openDev();
    await exitQa.click();
    await verifyHeadingFocus();
    await verifyOverviewEntry();
    assert.equal(await qaRole.count(), 0);
    assert.equal(await page.getByText(/Alex/).count(), 0);
    assert.equal(
      await banner.getByText("Google sign-in", { exact: true }).count(),
      0,
    );
    await verifyLabels(width, [enterQa, overviewSandbox]);
    assert.equal(await exitQa.count(), 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    const preview = await call("/api/session", browserCookie);
    assert.equal(preview.status, 200);
    assert.deepEqual(
      JSON.parse(preview.body),
      JSON.parse(originalSession.body),
    );
    const list = await call(
      "/v2/projects/notarydash/locations/us-west1/services",
      browserCookie,
      "GET",
      labHeaders,
    );
    assert.equal(list.status, 403);
    await enterQa.click();
    await openDev();
    await exitQa.waitFor();
    await closeDev();
    await account.focus();
    await page.keyboard.press("Enter");
    const signedOut = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/google/logout",
    );
    await menu.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    assert.equal((await signedOut).status(), 200);
    await page.getByRole("link", { name: "Continue with Google" }).waitFor();
    await page.reload();
    await page.getByRole("link", { name: "Continue with Google" }).waitFor();
    assert.equal(await banner.count(), 0);
    assert.equal((await call("/api/session", browserCookie)).status, 401);
    console.log("Completed QA, sandbox and sign-out at " + width + "px");
  }
  assert.deepEqual(errors, []);
  assert.equal((await call(labPath, cookie, "GET", labHeaders)).status, 401);
  assert.equal(
    (
      await call("/api/session", cookie, "GET", {
        ...qaHeaders,
        "x-iris-demo-actor": "admin",
      })
    ).status,
    401,
  );
  browserCookie = secondCookie;
  const expiryPage = await browser.newPage();
  await expiryPage.clock.install();
  await expiryPage.route("**/*", (route) =>
    new URL(route.request().url()).origin === base
      ? route.continue()
      : route.abort(),
  );
  await expiryPage.goto(base);
  await expiryPage.getByRole("button", { name: "Dev", exact: true }).click();
  await expiryPage.getByRole("button", { name: "Open QA as Admin" }).click();
  await expiryPage.getByRole("button", { name: "Dev", exact: true }).click();
  await expiryPage
    .getByRole("combobox", { name: "Simulation role" })
    .click();
  await expiryPage.getByRole("option", { name: /Alex/ }).click();
  const expiry = JSON.parse(beforeSecond.body).expires;
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.timers.setTime(expiry + 1000);
  await expiryPage.clock.fastForward(16 * 60 * 1000);
  await expiryPage
    .getByRole("link", { name: "Continue with Google" })
    .waitFor();
  assert.equal(
    await expiryPage.getByRole("combobox", { name: "Simulation role" }).count(),
    0,
  );
  assert.equal(
    await expiryPage.getByRole("combobox", { name: "Demo identity" }).count(),
    0,
  );
  assert.equal(
    (
      await call("/api/session", secondCookie, "GET", {
        ...qaHeaders,
        "x-iris-demo-actor": "alex",
      })
    ).status,
    401,
  );
  console.log(
    "Expired signed-in QA returns to Google sign-in without a fixture fallback",
  );
  assert.equal(externalFetch.mock.callCount(), 0);
});
