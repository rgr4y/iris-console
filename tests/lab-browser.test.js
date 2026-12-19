import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  monitorPage,
  startBrowser,
  startFixture,
  verifyFormattedJson,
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
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/lab/apply")
      applies.push(request.method());
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const dialog = page.getByRole("dialog");

  await page.goto(origin + "/#settings");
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
  await page.getByRole("combobox", { name: "Simulation role" }).click();
  await page.getByRole("option", { name: "Operator", exact: true }).click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  const environment = page.getByRole("combobox", {
    name: "Environment",
    exact: true,
  });
  await environment.click();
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
  console.log(
    "Opened sandbox explicitly and chose the operator development scope",
  );

  await button("Adopt service").click();
  await button("Review change").click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await heading("Applications").waitFor();
  assert.deepEqual(applies, []);
  console.log("Canceled the reviewed change without sending an apply request");

  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+k" : "Control+k",
  );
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
  await button("Details").first().click();
  await verifyFormattedJson(dialog);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  console.log("Opened scoped Logs from the keyboard command palette");

  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+k" : "Control+k",
  );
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
  await page
    .getByText(snapshot.scope.revision, { exact: false })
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
