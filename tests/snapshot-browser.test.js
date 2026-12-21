import test from "node:test";
import assert from "node:assert/strict";
import { startFixture, startBrowser, monitorPage } from "./helpers/fixture.js";

// Stored snapshots show at once with a refresh indicator; the live read then
// replaces them, and only what changed fades in.
test("pages show the stored snapshot, then fade in only what changed", async (t) => {
  const base = await startFixture(t, 49320);
  const page = await (await startBrowser(t)).newPage();
  const errors = monitorPage(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  const service = (name, state = "CONDITION_SUCCEEDED") => ({
    name,
    status: state === "CONDITION_SUCCEEDED" ? "Ready" : "Failed",
    instances: 1,
    sampledAt: new Date().toISOString(),
  });
  const inventory = (services) => ({
    configured: true,
    project: "test-project",
    regions: [{ region: "us-west1", services, workers: [], builds: [] }],
  });
  const run = (state) => ({
    id: "run-1",
    actor: "ops@example.test",
    job: "notarydash-migrate",
    state,
    hasOperation: true,
    createdAt: Date.now() - 60000,
    updatedAt: Date.now() - 60000,
  });
  const jobs = (state, history) => ({
    jobs: [
      {
        id: "notarydash-migrate",
        allowed: true,
        latest: {
          execution: "e-1",
          state,
          createdAt: yesterday,
          completedAt: null,
        },
      },
      { id: "notarydash-artisan-up", allowed: true, latest: null },
      { id: "notarydash-artisan-down", allowed: true, latest: null },
    ],
    history,
  });
  const live = {
    inventory: Promise.withResolvers(),
    jobs: Promise.withResolvers(),
  };
  const statusCalls = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const respond = (json) => route.fulfill({ json });
    const cached = url.search === "?cached=1";
    switch (url.pathname) {
      case "/api/google/status":
        return respond({ requiresLogin: true, signedIn: true });
      case "/api/session":
        return respond({
          google: true,
          expires: Date.now() + 900000,
          actor: "google",
          users: [],
          permissions: [],
          resources: [],
          identities: [],
          iamMode: "fixture",
          version: 1,
        });
      case "/api/builds":
        return cached
          ? route.fulfill({ status: 204 })
          : respond({
              project: "p",
              groups: [],
              fresh: true,
              checkedAt: new Date().toISOString(),
            });
      case "/api/cloud-run":
        if (cached)
          return respond({
            ...inventory([service("web"), service("api")]),
            checkedAt: yesterday,
            cached: true,
          });
        await live.inventory.promise;
        return respond({
          ...inventory([
            service("web"),
            service("api", "FAILED"),
            service("worker"),
          ]),
          checkedAt: new Date().toISOString(),
        });
      case "/api/live-jobs":
        // The snapshot has an in-flight run: it must not drive status polling.
        if (cached)
          return respond({
            ...jobs("succeeded", [run("running")]),
            checkedAt: Date.parse(yesterday),
            cached: true,
          });
        await live.jobs.promise;
        return respond({
          ...jobs("failed", [run("succeeded")]),
          checkedAt: Date.now(),
        });
      case "/api/live-jobs/status":
        statusCalls.push(route.request().postDataJSON());
        return respond(run("succeeded"));
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto(base);
  const node = (name) =>
    page.getByRole("button", { name: new RegExp("^" + name + "\\b") });
  const motion = (locator) =>
    locator.evaluate((el) => [
      el.classList.contains("iris-fresh"),
      getComputedStyle(el).animationName,
    ]);
  await node("api").getByText("Ready").waitFor();
  await page.getByText("Refreshing…").waitFor();
  await page.getByText(/Checked .* · 1d ago|Checked .* · 24h ago/).waitFor();
  const web = await node("web").elementHandle();
  live.inventory.resolve();
  await node("api").getByText("Failed").waitFor();
  await page.getByText("Refreshing…").waitFor({ state: "detached" });
  assert.equal(
    await web.evaluate((el) => el.isConnected),
    true,
    "unchanged card kept its node",
  );
  assert.deepEqual(await motion(node("web")), [false, "none"]);
  assert.deepEqual(await motion(node("api")), [true, "iris-view"]);
  assert.deepEqual(await motion(node("worker")), [true, "iris-view"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForSelector('html[data-motion="reduce"]');
  assert.equal((await motion(node("api")))[1], "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await page.goto(base + "/#jobs");
  const row = (job) =>
    page.locator("tr", { has: page.getByTestId("last-" + job) });
  await row("notarydash-migrate").getByText("Succeeded").waitFor();
  await page.getByText("Refreshing…").waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Execute notarydash-migrate" })
      .isDisabled(),
    true,
  );
  await page.waitForTimeout(300);
  const unchanged = await row("notarydash-artisan-up").elementHandle();
  live.jobs.resolve();
  await row("notarydash-migrate").getByText("Failed").waitFor();
  await page.getByText("Refreshing…").waitFor({ state: "detached" });
  assert.equal(await unchanged.evaluate((el) => el.isConnected), true);
  assert.deepEqual(await motion(row("notarydash-artisan-up")), [false, "none"]);
  assert.deepEqual(await motion(row("notarydash-migrate")), [
    true,
    "iris-view",
  ]);
  assert.equal(
    await page
      .getByRole("button", { name: "Execute notarydash-migrate" })
      .isDisabled(),
    false,
  );
  assert.deepEqual(statusCalls, [], "a stored in-flight run never polls");
  assert.deepEqual(errors, []);
});
