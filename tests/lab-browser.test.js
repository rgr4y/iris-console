import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  monitorPage,
  startBrowser,
  startFixture,
  revealResourceJson,
} from "./helpers/fixture.js";

test("sandbox supports keyboard search, review cancellation and navigation at 390px", async (t) => {
  const origin = await startFixture(t, 49174);
  const browser = await startBrowser(t);
  const context = await browser.newContext({
    viewport: { width: 1400, height: 930 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = monitorPage(page);
  const applies = [];
  const scopedReads = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/lab/apply") applies.push(request.method());
    if (url.pathname === "/api/lab" && url.searchParams.has("scope")) {
      scopedReads.push(url.searchParams.get("scope"));
    }
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  // The sandbox window is itself a dialog; this means the ones opened inside it.
  const dialog = page.locator('[role="dialog"]:not(.sandbox-window)');

  await page.goto(origin + "/#admin");
  await heading("Project settings").waitFor();
  const avatar = page
    .getByRole("link", { name: "Iris overview" })
    .locator("img");
  await avatar.waitFor();
  const logoUrl = new URL(await avatar.evaluate((image) => image.currentSrc));
  assert.ok(logoUrl.protocol === "data:" || logoUrl.origin === origin);
  const actualLogo = await (await fetch(logoUrl)).text();
  const expectedLogo = await readFile(
    new URL("../docs/logos/signal.svg", import.meta.url),
    "utf8",
  );
  const [served, reference] = await page.evaluate(
    (markup) =>
      markup.map(
        (svg) =>
          new DOMParser().parseFromString(svg, "image/svg+xml").documentElement
            .outerHTML,
      ),
    [actualLogo, expectedLogo],
  );
  assert.equal(served, reference);
  assert.equal(
    await page.locator('link[rel="icon"]').getAttribute("href"),
    logoUrl.href,
  );
  await page.getByRole("button", { name: "Toggle color mode" }).click();
  await page.waitForFunction(
    (light) =>
      document.querySelector('link[rel="icon"]')?.getAttribute("href") !==
      light,
    logoUrl.href,
  );
  const darkIcon = await page.locator('link[rel="icon"]').getAttribute("href");
  assert.equal(
    new URL(await avatar.evaluate((image) => image.currentSrc)).href,
    darkIcon,
  );
  const darkSvg = await (await fetch(new URL(darkIcon, origin))).text();
  const expectedDark = await readFile(
    new URL("../app/assets/iris-dark.svg", import.meta.url),
    "utf8",
  );
  const darkMarkup = await page.evaluate(
    (items) =>
      items.map(
        (svg) =>
          new DOMParser().parseFromString(svg, "image/svg+xml").documentElement
            .outerHTML,
      ),
    [darkSvg, expectedDark],
  );
  assert.equal(darkMarkup[0], darkMarkup[1]);
  for (const width of [1400, 390]) {
    await page.setViewportSize({ width, height: 930 });
    const colors = await page.evaluate(() =>
      ["header", "nav[aria-label=Workspace]", "main"].map((selector) => {
        let el = document.querySelector(selector);
        while (
          el &&
          getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)"
        )
          el = el.parentElement;
        return el ? getComputedStyle(el).backgroundColor : null;
      }),
    );
    assert.ok(colors.every(Boolean));
    assert.equal(colors[0], colors[1]);
    assert.equal(colors[0], colors[2]);
    await page.getByRole("button", { name: "Toggle color mode" }).click();
    await page.waitForFunction(
      (light) =>
        document.querySelector('link[rel="icon"]')?.getAttribute("href") ===
        light,
      logoUrl.href,
    );
    assert.equal(
      new URL(await avatar.evaluate((image) => image.currentSrc)).href,
      logoUrl.href,
    );
    await page.getByRole("button", { name: "Toggle color mode" }).click();
    await page.waitForFunction(
      (dark) =>
        document.querySelector('link[rel="icon"]')?.getAttribute("href") ===
        dark,
      darkIcon,
    );
    assert.equal(
      new URL(await avatar.evaluate((image) => image.currentSrc)).href,
      darkIcon,
    );
  }
  await page.setViewportSize({ width: 1400, height: 930 });
  await page.getByRole("button", { name: "Toggle color mode" }).click();
  await page.waitForFunction(
    (light) =>
      document.querySelector('link[rel="icon"]')?.getAttribute("href") ===
      light,
    logoUrl.href,
  );
  await page.evaluate(() => {
    location.hash = "overview";
  });
  await page
    .getByRole("navigation", { name: "Workspace" })
    .locator('[href="#overview"][aria-current="page"]')
    .waitFor();
  await page
    .getByRole("link", { name: "Open sandbox", exact: true })
    .or(button("Open sandbox"))
    .click();
  const role = page.getByRole("combobox", {
    name: "Simulation role",
    exact: true,
  });
  await role.getByText("Choose a role", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("combobox", { name: "Environment", exact: true })
      .isVisible(),
    false,
  );
  await role.click();
  await page.getByRole("option", { name: "Operator", exact: true }).click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  const environment = page.getByRole("combobox", {
    name: "Environment",
    exact: true,
  });
  await environment
    .getByText("Choose an environment", { exact: true })
    .waitFor();
  assert.deepEqual(scopedReads, []);
  const findEnvironment = page.getByRole("textbox", {
    name: "Find environment",
  });
  assert.equal(await findEnvironment.isVisible(), false);
  await button("Filter environments").click();
  await findEnvironment.fill("no matching fixture");
  await page.getByText("No environments found.", { exact: true }).waitFor();
  await button("Clear filters").click();
  await environment.click();
  assert.equal(await page.getByRole("option", { name: /Acme/ }).count(), 0);
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/lab" &&
        new URL(response.url()).searchParams.has("scope"),
    ),
    page.getByRole("option", { name: /Development/i }).click(),
  ]);
  const snapshot = await response.json();
  assert.equal(response.status(), 200, snapshot.error?.message);
  assert.equal(snapshot.scope.id, "nd-dev");
  await heading("Applications").waitFor();
  assert.deepEqual(scopedReads, ["nd-dev"]);
  const refresh = button("Refresh");
  assert.equal(await refresh.count(), 1);
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).searchParams.get("scope") === "nd-dev",
    ),
    refresh.click(),
  ]);
  assert.deepEqual(scopedReads, ["nd-dev", "nd-dev"]);
  console.log(
    "Opened sandbox explicitly and chose the operator development scope",
  );

  const commandShortcut =
    process.platform === "darwin" ? "Meta+k" : "Control+k";
  const quickActions = page.getByRole("region", {
    name: "Quick actions",
    exact: true,
  });
  const setup = button("Application setup");
  await setup.waitFor();
  assert.equal(await button("Discover services").isVisible(), false);
  assert.equal(await button("Adopt service").isVisible(), false);
  assert.equal(await heading("Service mappings").isVisible(), false);
  await quickActions
    .getByRole("button", { name: "View logs", exact: true })
    .click();
  await heading("Logs").waitFor();
  assert.deepEqual(applies, []);
  console.log(
    "Opened scoped Logs from Quick actions without submitting a change",
  );

  await page.keyboard.press(commandShortcut);
  await dialog.getByRole("option", { name: /^Applications\b/ }).click();
  await dialog.waitFor({ state: "hidden" });
  await heading("Applications").waitFor();
  await setup.click();
  await button("Adopt service").click();
  await button("Review change").click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await heading("Applications").waitFor();
  assert.deepEqual(applies, []);
  console.log("Canceled the reviewed change without sending an apply request");

  await page.keyboard.press(commandShortcut);
  await dialog.waitFor();
  const search = dialog.locator("input");
  assert.equal(
    await search.evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.type("Log");
  await dialog
    .getByRole("option", { name: /^Applications\b/ })
    .waitFor({ state: "hidden" });
  const logEntry = dialog.getByRole("option", { name: /^Logs\b/ });
  const drainEntry = dialog.getByRole("option", { name: /^Log drain\b/ });
  await logEntry.waitFor();
  await drainEntry.waitFor();
  await page.keyboard.press("End");
  assert.equal(
    await search.getAttribute("aria-activedescendant"),
    await drainEntry.getAttribute("id"),
  );
  await page.keyboard.press("Home");
  assert.equal(
    await search.getAttribute("aria-activedescendant"),
    await logEntry.getAttribute("id"),
  );
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await heading("Logs").waitFor();
  const logDetails = button("Details").first();
  await logDetails.click();
  await revealResourceJson(dialog);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await logDetails.and(page.locator(":focus")).waitFor();
  await logDetails.click();
  const resourceJson = dialog.getByRole("button", {
    name: "Resource JSON",
    exact: true,
  });
  await resourceJson.waitFor();
  assert.equal(
    await dialog.getByLabel("Formatted JSON response").isVisible(),
    false,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "Copy JSON", exact: true })
      .count(),
    0,
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  console.log("Opened scoped Logs from the keyboard command palette");

  await page.keyboard.press(commandShortcut);
  await dialog.waitFor();
  await search.fill("Applications");
  await dialog
    .getByRole("option", { name: /^Deployments\b/ })
    .waitFor({ state: "hidden" });
  const applicationsEntry = dialog.getByRole("option", {
    name: /^Applications\b/,
  });
  const newApplicationEntry = dialog.getByRole("option", {
    name: /^New application\b/,
  });
  await applicationsEntry.waitFor();
  await newApplicationEntry.waitFor();
  await page.keyboard.press("Home");
  assert.equal(
    await search.getAttribute("aria-activedescendant"),
    await applicationsEntry.getAttribute("id"),
  );
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await search.getAttribute("aria-activedescendant"),
    await newApplicationEntry.getAttribute("id"),
  );
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await heading("New application").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  const destination = page.getByRole("combobox", {
    name: "Sandbox destination",
  });
  await destination.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: /Deployments/ }).click();
  await heading("Deployments").waitFor();
  const releaseHistory = heading("Active and history");
  const runtimeDependency = heading("Runtime dependency");
  await releaseHistory.waitFor();
  await runtimeDependency.waitFor();
  assert.ok(
    (await releaseHistory.boundingBox()).y <
      (await runtimeDependency.boundingBox()).y,
  );
  const retryExplanation = /No failed preview setups to retry\./;
  assert.equal(await page.getByText(retryExplanation).isVisible(), false);
  await button("More actions").click();
  const moreActions = page.getByRole("menu");
  await moreActions.getByText("Previews", { exact: true }).waitFor();
  const retryPreview = moreActions.getByRole("menuitem", {
    name: /Retry preview setup.*No failed preview setups to retry/i,
  });
  await retryPreview.waitFor();
  assert.equal(await retryPreview.getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Escape");
  await moreActions.waitFor({ state: "hidden" });
  const environmentDetails = button("Environment details");
  const servingRevision = page.getByText("Serving revision", { exact: true });
  assert.equal(await servingRevision.isVisible(), false);
  await environmentDetails.click();
  await servingRevision.waitFor();
  await page
    .getByText(snapshot.scope.revision, { exact: true })
    .first()
    .waitFor();
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  assert.deepEqual(dimensions, { viewport: 390, document: 390 });
  console.log(
    "Opened Deployments with the serving revision visible and no horizontal overflow",
  );

  await button("Change role or environment").click();
  await role.click();
  await page.getByRole("option", { name: "Viewer", exact: true }).click();
  await environment
    .getByText("Choose an environment", { exact: true })
    .waitFor();
  await environment.click();
  assert.equal(
    await page.getByRole("option", { name: /Production|Acme/ }).count(),
    0,
  );
  await page.getByRole("option", { name: /NotaryDash.*Development/ }).click();
  await heading("Applications").waitFor();
  const environmentList = heading("Environments").locator("..");
  await environmentList.getByText("Development", { exact: true }).waitFor();
  assert.equal(
    await environmentList.getByText("Production", { exact: true }).count(),
    0,
  );
  await setup.click();
  await button("Discover services").waitFor();
  assert.equal(await button("Adopt service").count(), 0);
  assert.deepEqual(applies, []);
  console.log(
    "Viewer can inspect Development without seeing other scopes or adoption controls",
  );

  await page
    .getByRole("link", { name: "Leave sandbox", exact: true })
    .or(button("Leave sandbox"))
    .click();
  await page
    .getByRole("link", { name: "Open sandbox", exact: true })
    .or(button("Open sandbox"))
    .waitFor();
  assert.deepEqual(errors, []);
});
