import assert from "node:assert/strict";
import test from "node:test";
import {
  choose,
  monitorPage,
  navigate,
  startBrowser,
  startFixture,
  revealResourceJson,
  verifyFormattedJson,
} from "./helpers/fixture.js";

async function localPage(t, origin) {
  const browser = await startBrowser(t);
  const context = await browser.newContext({
    viewport: { width: 1400, height: 930 },
    reducedMotion: "reduce",
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const page = await context.newPage();
  const errors = monitorPage(page);
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

function stackRegion(page) {
  // With the sandbox open, the page underneath can show a stack too; the
  // sandbox window comes later in the document.
  return page
    .getByRole("region", { name: "Application stack", exact: true })
    .last();
}

function stackCard(page, name) {
  return stackRegion(page).getByRole("button", {
    name: new RegExp("^" + name + "\\b"),
  });
}

test("stack drill-down and clipboard stay in the selected operations sandbox", async (t) => {
  const origin = await startFixture(t, 49193);
  const page = await localPage(t, origin);
  await page.addInitScript(() => {
    window.clipboardFixture = { writes: [], denied: false };
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text) {
          if (window.clipboardFixture.denied)
            throw new DOMException("Clipboard denied", "NotAllowedError");
          window.clipboardFixture.writes.push(text);
        },
      },
    });
  });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  // The sandbox window is itself a dialog; this means the ones opened inside it.
  const dialog = page.locator('[role="dialog"]:not(.sandbox-window)');
  const applies = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/lab/apply") {
      applies.push(request.method());
    }
  });
  const identity = page.getByRole("combobox", { name: "Demo identity" });

  await page.goto(origin);
  await identity.waitFor();
  const originalIdentity = await identity.innerText();
  await page.getByRole("link", { name: "Open sandbox", exact: true }).click();
  await choose(page, "Simulation role", "Operator");
  await choose(page, "Environment", "NotaryDash · Development · us-west1");
  await heading("Applications").waitFor();
  const environments = heading("Environments");
  const stack = stackRegion(page);
  await environments.waitFor();
  await stack.waitFor();
  assert.ok(
    (await environments.boundingBox()).y < (await stack.boundingBox()).y,
  );
  const scope = heading("NotaryDash / Development").locator("..");
  const originalScope = await scope.innerText();
  assert.match(originalScope, /Current scope · Operator/);
  assert.match(originalScope, /notarydash · us-west1/);
  console.log("Opened NotaryDash Development as Operator");

  const specifications = stack.getByRole("switch", {
    name: "Show specifications",
  });
  const applicationCard = stackCard(page, "Application");
  assert.match(
    await applicationCard.innerText(),
    /\d+ (instance|service|replica)s?/i,
  );
  assert.match(await applicationCard.innerText(), /Healthy|Ready|Running/);
  assert.doesNotMatch(await applicationCard.innerText(), /Cloud Run/);
  assert.equal(await specifications.getAttribute("aria-checked"), "false");
  await specifications.click();
  assert.match(await applicationCard.innerText(), /Cloud Run/);
  await specifications.click();
  assert.doesNotMatch(await applicationCard.innerText(), /Cloud Run/);

  await applicationCard.focus();
  await page.keyboard.press("Enter");
  const application = await revealResourceJson(dialog);
  assert.equal(application.environment, "nd-dev");
  assert.equal(application.project, "notarydash");
  const copy = dialog.getByRole("button", { name: "Copy JSON", exact: true });
  const status = dialog.getByRole("status");
  await status.waitFor({ state: "attached" });
  assert.equal(await status.textContent(), "");
  const initialStatus = await status.elementHandle();
  async function verifyAnnouncement(message) {
    const announcement = status.and(page.getByText(message, { exact: true }));
    await announcement.waitFor();
    assert.equal(
      await announcement.evaluate(
        (element, initial) => element === initial,
        initialStatus,
      ),
      true,
    );
  }
  await copy.click();
  await verifyAnnouncement("JSON copied");
  const writes = [JSON.stringify(application, null, 2)];
  assert.deepEqual(
    await page.evaluate(() => window.clipboardFixture.writes),
    writes,
  );
  await page.evaluate(() => {
    window.clipboardFixture.denied = true;
  });
  await copy.click();
  await verifyAnnouncement("Could not copy JSON");
  await initialStatus.dispose();
  assert.deepEqual(
    await page.evaluate(() => window.clipboardFixture.writes),
    writes,
  );
  console.log("Checked highlighted JSON and both clipboard outcomes");

  async function drillDown(action, destination) {
    await dialog.getByRole("button", { name: action, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page
      .getByRole("heading", { name: destination, exact: true, level: 2 })
      .waitFor();
    await heading("Operations sandbox").waitFor();
    assert.equal(new URL(page.url()).hash, "#sandbox");
    assert.equal(await identity.count(), 0);
    assert.equal(await scope.innerText(), originalScope);
    console.log("Opened " + destination + " in the same sandbox scope");
  }

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await stack
    .getByRole("button", { name: /^Application\b/ })
    .and(page.locator(":focus"))
    .waitFor();
  await page.keyboard.press("Enter");
  await dialog
    .getByRole("button", { name: "Resource JSON", exact: true })
    .waitFor();
  assert.equal(
    await dialog.getByLabel("Formatted JSON response").isVisible(),
    false,
  );
  await drillDown("View web service", "Web service");

  await page.setViewportSize({ width: 390, height: 844 });
  await choose(page, "Sandbox destination", "Workspace · Applications");
  const findResource = stack.getByRole("button", {
    name: "Find a resource",
    exact: true,
  });
  await findResource.focus();
  await page.keyboard.press("Enter");
  const databaseItem = page.getByRole("menuitem", {
    name: "Database",
    exact: true,
  });
  await databaseItem.click();
  await dialog
    .getByRole("button", { name: "Resource JSON", exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await findResource.and(page.locator(":focus")).waitFor();
  await stackCard(page, "Database").click();
  await drillDown("View shared resources", "Shared resources");

  await choose(page, "Sandbox destination", "Workspace · Applications");
  await stackCard(page, "Queue workers").click();
  await revealResourceJson(dialog);
  const dimensions = await dialog.evaluate((element) => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    drawer: element.getBoundingClientRect().width,
  }));
  assert.equal(dimensions.viewport, 390);
  assert.equal(dimensions.document, 390);
  assert.ok(dimensions.drawer <= 390);
  await drillDown("View worker pools", "Worker pools");

  const back = page.getByRole("button", {
    name: "Back to application",
    exact: true,
  });
  for (const [card, action, destination] of [
    ["Scheduler", "View schedules", "Schedules"],
    ["Database", "View databases", "Databases"],
  ]) {
    await back.click();
    await stackCard(page, card).click();
    await drillDown(action, destination);
    const destinationHeading = page.getByRole("heading", {
      name: destination,
      exact: true,
      level: 2,
    });
    await destinationHeading.and(page.locator(":focus")).waitFor({
      timeout: 3000,
    });
    const box = await destinationHeading.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 844);
    assert.equal(await back.isVisible(), true);
  }
  await back.click();
  await stack.waitFor();
  assert.deepEqual(applies, []);
  console.log(
    "Checked focused mobile destinations, return navigation and no apply",
  );

  await page
    .getByRole("button", { name: "Change role or environment" })
    .click();
  await choose(page, "Environment", /NotaryDash.*Production/);
  await heading("NotaryDash / Production").waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await heading("NotaryDash / Development").count(), 0);

  await page.getByRole("link", { name: "Leave sandbox", exact: true }).click();
  await identity.waitFor();
  assert.equal(await identity.innerText(), originalIdentity);
});

test("standalone stack links to Services and Audit formats scaling details", async (t) => {
  const origin = await startFixture(t, 49194);
  const page = await localPage(t, origin);
  const service =
    "/v2/projects/notarydash/locations/us-west1/services/notarydash-web";
  const scaling = { minInstanceCount: 3, maxInstanceCount: 5 };
  const response = await fetch(
    origin +
      service +
      "?updateMask=template.scaling.minInstanceCount,template.scaling.maxInstanceCount",
    {
      method: "PATCH",
      headers: {
        "X-Iris-Demo-Actor": "admin",
        "Content-Type": "application/json",
        "If-Match": "1",
      },
      body: JSON.stringify({
        name: service.slice(4),
        etag: "1",
        template: { scaling },
      }),
    },
  );
  assert.equal(response.status, 200);

  await page.goto(origin + "/#overview");
  await stackCard(page, "Application").click();
  // The sandbox window is itself a dialog; this means the ones opened inside it.
  const dialog = page.locator('[role="dialog"]:not(.sandbox-window)');
  await revealResourceJson(dialog);
  const services = dialog.getByRole("link", {
    name: "View services",
    exact: true,
  });
  assert.equal(await services.getAttribute("href"), "#services");
  await services.click();
  await dialog.waitFor({ state: "hidden" });
  await page
    .getByRole("navigation", { name: "Workspace" })
    .locator('[aria-current="page"][href="#services"]')
    .waitFor();
  console.log("Followed the standalone stack link to Services");

  await navigate(page, "audit");
  assert.deepEqual(await verifyFormattedJson(page), scaling);
  console.log("Verified formatted JSON for the synthetic scaling audit entry");
});
