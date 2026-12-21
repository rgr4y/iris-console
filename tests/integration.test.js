import test from "node:test";
import assert from "node:assert/strict";
import {
  startFixture,
  revealResourceJson,
  verifyFormattedJson,
  startBrowser,
  monitorPage,
  choose,
  navigate,
} from "./helpers/fixture.js";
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
  await startFixture(t, 4784);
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
  const browser = await startBrowser(t, process.env.IRIS_BROWSER);
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 980 } });
    const errors = monitorPage(page);
    async function capture(name) {
      if (process.env.IRIS_SCREENSHOTS !== "1") return;
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: "docs/" + name + "-" + width + ".png",
        animations: "disabled",
        fullPage: name !== "permission-review",
      });
    }
    await page.goto(base);
    await page.locator("h1").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await capture("overview");
    await page.getByLabel("Toggle color mode").click();
    await page.locator("html.dark").waitFor();
    await capture("overview-dark");
    await page.getByLabel("Toggle color mode").click();
    await page.locator("html.light").waitFor();
    if (width === 1440) {
      assert((await page.locator("svg.links path").count()) > 0);
    }
    await page
      .getByRole("button", { name: "Find a resource", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Storage buckets" }).click();
    await revealResourceJson(page.getByRole("dialog"));
    await page
      .getByText("Local configuration only", { exact: false })
      .waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "hidden" });
    await page
      .getByRole("region", { name: "Application stack" })
      .getByRole("button", { name: /^Database\b/ })
      .click();
    await revealResourceJson(page.getByRole("dialog"));
    await page
      .locator("[role=dialog] pre")
      .getByText(/MYSQL_8_4/)
      .or(page.locator("[role=dialog] pre").filter({ hasText: "MYSQL_8_4" }))
      .first()
      .waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "hidden" });
    const go = async (route) => {
      console.log(width, route);
      await navigate(page, route);
      assert(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
        route + " overflow",
      );
    };
    await go("monitoring");
    await go("access");
    await page.getByRole("checkbox").first().waitFor();
    await capture("access");
    if (width === 1440) {
      await choose(page, "Override for compute.scale", "Grant");
      await page.getByRole("button", { name: "Review changes" }).click();
      const dialog = page.getByRole("dialog", { name: "Review permissions" });
      await dialog
        .getByRole("heading", { name: "Gains access" })
        .locator("..")
        .getByText("compute.scale", { exact: true })
        .waitFor();
      assert(
        !(await call("/api/session", "alex")).permissions.includes(
          "compute.scale",
        ),
      );
      await capture("permission-review");
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await page
        .getByText(/Simulation saved · alex/)
        .first()
        .waitFor();
      await choose(page, "Demo identity", "Alex · Developer");
      await page.locator('[href="#access"]').waitFor({ state: "detached" });
      await go("services");
      await page
        .locator('[aria-label="Set scaling for notarydash-web"]')
        .click();
      await page.locator("input[type=number]").first().fill("3");
      await page
        .getByRole("button", { name: "Review scaling", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Confirm scaling", exact: true })
        .click();
      await page
        .getByText(/Simulation saved · notarydash-web$/)
        .first()
        .waitFor();
      assert.equal((await call(web)).template.scaling.minInstanceCount, 3);
      await choose(page, "Demo identity", "Rob · Admin");
      await page.locator('[href="#access"]').waitFor();
    } else {
      await choose(page, "Override for compute.scale", "Deny");
      await page.getByRole("button", { name: "Review changes" }).click();
      const dialog = page.getByRole("dialog", { name: "Review permissions" });
      await dialog.getByRole("heading", { name: "Loses access" }).waitFor();
      await capture("permission-review");
      const before = await call("/api/session", "alex");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "hidden" });
      const after = await call("/api/session", "alex");
      assert.equal(before.version, after.version);
      assert(after.permissions.includes("compute.scale"));
    }
    await go("services");
    await page
      .getByRole("button", { name: "API response", exact: true })
      .first()
      .click();
    await verifyFormattedJson(page.getByRole("dialog"));
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await go("releases");
    if (width === 1440) {
      await page.getByText("Rollback", { exact: true }).first().click();
      await page.getByText("Confirm rollback").click();
      await page
        .getByText(/Simulation saved · notarydash-web-00041/)
        .first()
        .waitFor();
      assert.match((await call(web)).traffic[0].revision, /00041/);
      await page.getByText("Run migration", { exact: true }).click();
      await page.getByText("Confirm migration run").click();
      await page
        .getByText(/Simulation saved · notarydash-migrate/)
        .first()
        .waitFor();
    }
    for (const pageName of ["logs", "storage", "audit", "settings"])
      await go(pageName);
    await page.getByRole("switch", { name: /Interface sounds/ }).waitFor();
    await capture("feedback");
    await page.getByText("Check fixture permissions").click();
    await page.getByText("Granted", { exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
