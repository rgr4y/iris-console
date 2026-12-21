import test from "node:test";
import assert from "node:assert/strict";
import { startFixture, startBrowser, monitorPage } from "./helpers/fixture.js";
test("Builds shows active runs first, hides QA and requires confirmation", async (t) => {
  const base = await startFixture(t, 4849);
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  const errors = monitorPage(page);
  let fresh = true,
    executions = 0,
    missing = true;
  const rows = ["app", "www", "customer-kb", "webhook"].map((name, i) => ({
    id: "id" + i,
    name,
    repo: "org/" + name,
    branch: "main",
    allowed: i < 3,
  }));
  const inventory = Promise.withResolvers();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const respond = (json) => route.fulfill({ json });
    if (path === "/api/google/status")
      return respond({ requiresLogin: true, signedIn: true });
    if (path === "/api/session")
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
    if (path === "/api/cloud-run") {
      await inventory.promise;
      return respond({ configured: false });
    }
    if (path === "/api/live-jobs")
      return respond({ enabled: false, jobs: [], history: [] });
    if (path === "/api/builds")
      return respond({
        project: "test-project",
        checkedAt: new Date().toISOString(),
        fresh,
        groups: [
          {
            region: "us-west1",
            triggers: rows,
            builds: [
              {
                id: "old-123",
                triggerId: "id0",
                status: "SUCCESS",
                images: [],
                targets: [],
                steps: [{ name: "Published", status: "SUCCESS" }],
              },
              {
                id: "new-123",
                triggerId: "id1",
                status: "WORKING",
                images: [],
                targets: [],
                steps: [{ name: "Bundling", status: "WORKING" }],
              },
            ],
          },
        ],
      });
    if (path === "/api/builds/review") {
      assert.equal(req.headers()["x-iris-build"], "explicit");
      assert.deepEqual(req.postDataJSON(), { id: "id1", region: "us-west1" });
      return respond({
        ...rows[1],
        region: "us-west1",
        missing: missing ? ["cloudbuild.builds.create"] : [],
        token: missing ? undefined : "one-use",
      });
    }
    if (path === "/api/builds/execute") {
      assert.deepEqual(req.postDataJSON(), { confirm: true, token: "one-use" });
      executions++;
      return respond({ buildId: "new-123" });
    }
    throw Error(path);
  });
  await page.goto(base);
  const card = page.locator(".iris-shimmer").first();
  await card.waitFor({ timeout: 5000 });
  const animation = () => card.evaluate(el => getComputedStyle(el, "::after").animationName);
  assert.equal(await animation(), "iris-shimmer");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForSelector('html[data-motion="reduce"]');
  assert.equal(await animation(), "none");
  inventory.resolve();
  await card.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(() => getComputedStyle(document.body).fontFamily.includes("Google Sans Flex"), null, { timeout: 5000 });
  assert.ok(await page.evaluate(async () => (await document.fonts.load('500 14px "Google Sans Flex Variable"', 'Iris')).length > 0));
  await page.getByRole("link", { name: "View builds and triggers" }).click();
  await page.getByText("Bundling", { exact: true }).waitFor();
  for (const icon of ["code-bracket", "arrow-top-right-on-square"]) {
    await page.waitForFunction((name) =>
      [...document.querySelectorAll(`[class*="heroicons:${name}"]`)].some(
        (el) => el.querySelector("path") || getComputedStyle(el).maskImage !== "none",
      ), icon, { timeout: 5000 });
  }
  assert.equal(
    await page.getByRole("button", { name: "Run webhook" }).count(),
    0,
  );
  assert.equal(await page.getByText("Open QA as Admin").count(), 0);
  await page.getByRole("button", { name: /old-123/ }).click();
  await page.getByText("Published", { exact: true }).waitFor();
  const dialog = page.getByRole("dialog");
  const button = (name) => page.getByRole("button", { name, exact: true });
  for (const width of [1400, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await button("Run www").click();
    await dialog.getByText("Run trigger", { exact: true }).waitFor();
    await button("Review build").click();
    if (missing) {
      await dialog.getByText("Runner access required").waitFor();
      assert.equal(await button("Confirm run").count(), 0);
      missing = false;
    } else await button("Confirm run").waitFor();
    assert.equal(executions, 0);
    await button(width === 320 ? "Confirm run" : "Cancel").click();
    await dialog.waitFor({ state: "hidden" });
  }
  await page.getByText(/www submitted/).waitFor();
  assert.equal(executions, 1);
  fresh = false;
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/builds");
  await button("Refresh builds").click();
  await refreshed;
  await button("Run www").click();
  const login = dialog.getByRole("link", { name: "Sign in with Google" });
  await login.waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((mode) => {
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(mode);
    }, theme);
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] a').getAnimations().length);
    const ratio = await login.evaluate((el) => {
      const luminance = (color) => {
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, alpha] = Array.from(ctx.getImageData(0, 0, 1, 1).data);
        if (alpha !== 255) throw Error("Expected opaque button colors");
        return [r, g, b].reduce((sum, byte, i) => {
          const c = byte / 255;
          return sum + [0.2126, 0.7152, 0.0722][i] *
            (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        }, 0);
      };
      const style = getComputedStyle(el);
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    console.log(theme, "sign-in contrast", ratio);
    assert.ok(ratio >= 4.5);
  }
  assert.deepEqual(errors, []);
});
