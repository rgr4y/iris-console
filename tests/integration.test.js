import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
const base = "http://127.0.0.1:4784";
const root = "/v2/projects/notarydash/locations/us-west1";
const web = root + "/services/notarydash-web";
const headers = (actor) => ({
  "X-Iris-Demo-Actor": actor,
  "Content-Type": "application/json",
});
async function call(
  path,
  actor = "admin",
  method = "GET",
  body,
  status = 200,
  version = 1,
) {
  const response = await fetch(base + path, {
    method,
    headers: { ...headers(actor), "If-Match": String(version) },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(
    response.status,
    status,
    path + " " + JSON.stringify(result.error),
  );
  return result;
}
test("Mock Google resources, least privilege and browser flows", async (t) => {
  const server = spawn(process.execPath, ["server/index.js", "--ephemeral"], {
    env: { ...process.env, PORT: "4784" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => server.kill());
  await once(server.stdout, "data");
  const endpoint =
    web +
    "?updateMask=template.scaling.minInstanceCount,template.scaling.maxInstanceCount";
  const body = {
    name: web.slice(4),
    etag: "1",
    template: { scaling: { minInstanceCount: 3, maxInstanceCount: 5 } },
  };
  assert.deepEqual(
    (
      await call(web + ":testIamPermissions", "lee", "POST", {
        permissions: ["run.services.get", "run.services.update"],
      })
    ).permissions,
    ["run.services.get"],
  );
  assert.equal((await call(root + "/services")).services.length, 3);
  assert.equal((await call(root + "/workerPools")).workerPools.length, 3);
  assert.equal(
    (await call("/v1/projects/notarydash/instances")).items[0].name,
    "notarydash-prod",
  );
  await call("/api/session", "unknown", "GET", null, 401);
  await call(
    root.replace("notarydash", "elsewhere") + "/services",
    "admin",
    "GET",
    null,
    404,
  );
  await call(endpoint, "alex", "PATCH", body, 403);
  await call(endpoint, "admin", "PATCH", { ...body, extra: true }, 400);
  await call(
    "/v2/entries:list",
    "lee",
    "POST",
    { resourceNames: ["projects/notarydash"] },
    403,
  );
  await call("/v1/projects/notarydash/secrets", "alex", "GET", null, 403);
  await call(
    "/v1/projects/notarydash/secrets/example/versions/latest:access",
    "admin",
    "GET",
    null,
    404,
  );
  await call(
    "/api/access/admin",
    "admin",
    "PATCH",
    { grants: [], sets: [], denies: [] },
    403,
  );
  await call(
    "/api/access/lee",
    "admin",
    "PATCH",
    { grants: ["access.update"], sets: [], denies: [] },
    400,
  );
  const scheduler = root + "/workerPools/notarydash-scheduler";
  await call(
    scheduler + "?updateMask=scaling.manualInstanceCount",
    "admin",
    "PATCH",
    {
      name: scheduler.slice(4),
      etag: "1",
      scaling: { manualInstanceCount: 2 },
    },
    400,
  );
  await call(
    root + "/jobs/notarydash-migrate:run",
    "admin",
    "POST",
    { overrides: {} },
    400,
  );
  const { permissions } = await call("/api/access/alex", "admin", "PATCH", {
    sets: ["Observer", "Capacity", "Maintenance"],
    grants: [],
    denies: ["compute.scale"],
  });
  assert(
    !permissions.includes("jobs.run") && !permissions.includes("compute.scale"),
  );
  await call(endpoint, "admin", "PATCH", body, 409);
  assert.equal((await call(web)).template.scaling.minInstanceCount, 2);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM,
  });
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 980 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") console.log(msg.text().slice(0, 180));
    });
    page.setDefaultTimeout(4000);
    await page.goto(base);
    await page.locator("h1").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: "docs/overview-" + width + ".png",
      fullPage: true,
    });
    const go = async (route) => {
      console.log(width, route);
      await page.locator('[href="#' + route + '"]').click();
      await page
        .locator('[aria-current=page][href="#' + route + '"]')
        .waitFor();
      assert(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        route + " overflow",
      );
    };
    await go("access");
    await page.screenshot({
      path: "docs/access-" + width + ".png",
      fullPage: true,
    });
    if (width === 1440) {
      await page
        .locator('[aria-label="Override for compute.scale"]')
        .selectOption("grant");
      await page.getByText("Save changes").click();
      await page.getByText(/Simulation saved/).waitFor();
      await page.locator("header select").selectOption("alex");
      await page.locator('[href="#access"]').waitFor({ state: "detached" });
      await go("services");
      await page
        .locator('[aria-label="Set scaling for notarydash-web"]')
        .click();
      await page.locator("input[type=number]").first().fill("3");
      page.once("dialog", (d) => d.accept());
      await page.getByText("Review scaling").click();
      await page.getByText(/Simulation saved/).waitFor();
      assert.equal((await call(web)).template.scaling.minInstanceCount, 3);
      await page.locator("header select").selectOption("admin");
      await page.locator('[href="#access"]').waitFor();
    }
    await go("services");
    await page.locator("summary").first().click();
    await page.locator("pre").first().waitFor();
    await go("releases");
    if (width === 1440) {
      await page.getByText("Rollback", { exact: true }).first().click();
      await page.getByText("Confirm rollback").click();
      await page.getByText(/Simulation saved/).waitFor();
      assert.match((await call(web)).traffic[0].revision, /00041/);
      await page.getByText("Run migration", { exact: true }).click();
      await page.getByText("Confirm migration run").click();
      await page.getByText(/Simulation saved · notarydash-migrate/).waitFor();
    }
    for (const pageName of ["logs", "storage", "audit", "settings"])
      await go(pageName);
    await page.getByText("Check fixture permissions").click();
    await page.getByText("Granted", { exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
