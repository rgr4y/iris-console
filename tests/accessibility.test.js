import test from "node:test";
import assert from "node:assert/strict";
import { AxeBuilder } from "@axe-core/playwright";
import {
  startFixture,
  startBrowser,
  monitorPage,
  navigate,
  choose,
} from "./helpers/fixture.js";

const destinations = {
  overview: "Recent releases",
  services: "Compute inventory",
  jobs: "Job definitions",
  monitoring: "Service health",
  releases: "Release history",
  logs: "Recent log entries",
  storage: "Data and network inventory",
  access: "Developers",
  requests: "Secret change requests",
  audit: "Operator activity",
  admin: "Project settings",
  settings: "IAM permission check",
};
async function checkView(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => ({
      id,
      target: nodes[0].target,
      reason: nodes[0].failureSummary,
    })),
    [],
    label,
  );
}
test("all workspace views pass the automated WCAG checks in light and dark modes", async (t) => {
  const origin = await startFixture(t, 4794);
  const browser = await startBrowser(t);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = monitorPage(page);
  await page.goto(origin);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByLabel("Toggle color mode").click();
    await page.locator("html." + theme).waitFor();
    for (const [route, title] of Object.entries(destinations)) {
      if (route !== "overview" || theme === "dark") await navigate(page, route);
      await page
        .getByRole("heading", { name: new RegExp(title) })
        .first()
        .waitFor();
      await checkView(page, theme + " " + route);
    }
    console.log("Checked " + Object.keys(destinations).length + " " + theme + " views");
  }
  assert.deepEqual(errors, []);
});
test("invalid inputs describe their errors and canceled actions restore focus without writing", async (t) => {
  const origin = await startFixture(t, 4795);
  const browser = await startBrowser(t);
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = monitorPage(page);
  const writes = [];
  page.on("request", (req) => {
    if (req.method() === "PATCH" || req.url().endsWith(":run"))
      writes.push(req.url());
  });
  await page.goto(origin + "/#services");
  await page
    .getByRole("button", {
      name: "Set scaling for notarydash-web",
      exact: true,
    })
    .click();
  const fields = page.locator("input[type=number]");
  const review = page.getByRole("button", {
    name: "Review scaling",
    exact: true,
  });
  await fields.first().fill("11");
  assert(await review.isDisabled());
  const descriptions = await fields.evaluateAll((inputs) =>
    inputs.map((input) => ({
      invalid: input.getAttribute("aria-invalid"),
      text: document.getElementById(input.getAttribute("aria-describedby"))
        ?.innerText,
    })),
  );
  assert.equal(descriptions.length, 2);
  for (const desc of descriptions) {
    assert.equal(desc.invalid, "true");
    assert.match(desc.text, /cannot exceed/);
  }
  await fields.first().fill("3");
  assert(await review.isEnabled());
  async function cancel(button) {
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert(
      await dialog
        .getByRole("button", { name: "Cancel" })
        .evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await button.evaluate((el) => el === document.activeElement));
  }
  await cancel(review);
  assert.equal(await fields.first().inputValue(), "3");
  await navigate(page, "releases");
  await cancel(
    page.getByRole("button", { name: "Run migration", exact: true }),
  );
  await cancel(
    page.getByRole("button", { name: /Review rollback to/ }).first(),
  );
  await page
    .getByRole("button", { name: /Compare notarydash/ })
    .first()
    .click();
  await page.getByRole("heading", { name: "Revision comparison" }).waitFor();
  await page.getByText("Currently serving", { exact: true }).waitFor();
  await navigate(page, "monitoring");
  await choose(page, "Time range", "Last 6 hours");
  const slider = page.getByRole("slider", { name: "Requests time" });
  await slider.focus();
  await page.keyboard.press("Home");
  assert.match(await slider.getAttribute("aria-valuetext"), /^08:00 UTC/);
  await page.keyboard.press("ArrowRight");
  assert.match(await slider.getAttribute("aria-valuetext"), /^08:12 UTC/);
  await page.keyboard.press("End");
  assert.match(await slider.getAttribute("aria-valuetext"), /^14:00 UTC/);
  await navigate(page, "logs");
  await page.getByPlaceholder("Search log entries").fill("no-such-entry");
  await page.getByText("No matching log entries.").waitFor();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("table").waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test("table columns and actions fit narrow cards without a horizontal swipe", async (t) => {
  const origin = await startFixture(t, 4796);
  const browser = await startBrowser(t);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = monitorPage(page);
  const overflow = [];
  await page.goto(origin);
  for (const route of [
    "overview",
    "services",
    "releases",
    "logs",
    "storage",
    "access",
  ]) {
    if (route !== "overview") await navigate(page, route);
    await page
      .getByRole("heading", { name: new RegExp(destinations[route]) })
      .waitFor();
    await page.locator("table tbody tr").first().waitFor();
    if (route === "releases") await page.locator("table").nth(1).waitFor();
    if (route === "services")
    {
      await page.getByRole("button", { name: "API response" }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: "Copy JSON" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const nav = page.getByRole("navigation", { name: "Workspace" });
      await nav
        .getByRole("button", { name: "Workspace navigation" })
        .or(nav.locator('[aria-current="page"]'))
        .waitFor();
      const failures = await page.evaluate(async () => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        const result = [];
        if (document.body.scrollWidth > innerWidth) result.push("body");
        for (const table of document.querySelectorAll("table")) {
          const container = table.parentElement;
          if (container.scrollWidth > container.clientWidth + 1)
            result.push([
              table.querySelector("th").innerText,
              container.clientWidth,
              container.scrollWidth,
            ]);
          const rect = container.getBoundingClientRect();
          for (const control of table.querySelectorAll("tbody button")) {
            const box = control.getBoundingClientRect();
            if (box.left < rect.left - 1 || box.right > rect.right + 1) {
              result.push(
                control.getAttribute("aria-label") || control.innerText,
              );
              break;
            }
          }
        }
        return result;
      });
      if (failures.length) overflow.push([route, width, failures]);
    }
  }
  assert.deepEqual(overflow, []);
  assert.deepEqual(errors, []);
});

test("switching to a viewer clears write feedback, restricted routes and privileged data", async (t) => {
  const origin = await startFixture(t, 4797);
  const browser = await startBrowser(t);
  const context = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 390, height: 840 },
  });
  const page = await context.newPage();
  const errors = monitorPage(page);
  const writes = [];
  page.on("request", (req) => {
    if (req.method() === "PATCH") writes.push([req.url(), req.postDataJSON()]);
  });
  await page.goto(origin + "/#access");
  const review = page.getByRole("button", {
    name: "Review changes",
    exact: true,
  });
  await review.waitFor();
  assert(await review.isDisabled());
  await page.getByRole("checkbox", { name: /^Capacity/ }).click();
  await choose(page, "Override for compute.scale", "Deny");
  const scaling = page.getByRole("row").filter({ hasText: "compute.scale" });
  assert.match(await scaling.innerText(), /No access/);
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review permissions" });
  await dialog.waitFor();
  await dialog.getByText("alex@example.invalid").waitFor();
  await dialog.getByText("Capacity", { exact: true }).waitFor();
  await dialog.getByText("No change to effective access.").waitFor();
  await checkView(page, "Mobile permission review");
  assert(
    await dialog
      .getByRole("button", { name: "Cancel" })
      .evaluate((el) => el === document.activeElement),
  );
  assert.deepEqual(writes, []);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
  assert(await review.evaluate((el) => el === document.activeElement));
  assert.match(await scaling.innerText(), /Deny/);
  await review.click();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  const toast = page.getByText("Simulation saved · alex", { exact: true });
  await toast.waitFor();
  assert.deepEqual(writes, [
    [
      origin + "/api/access/alex",
      {
        sets: ["Observer", "Diagnostics", "Capacity"],
        grants: [],
        denies: ["compute.scale"],
      },
    ],
  ]);
  assert(await review.isDisabled());
  await choose(page, "Demo identity", "Lee · Viewer");
  await page.waitForURL(origin + "/#overview");
  await page.locator("[data-node=notarydash-web]").waitFor();
  assert.equal(await toast.count(), 0);
  for (const route of ["access", "storage", "audit", "logs"]) {
    assert.equal(await page.locator('[href="#' + route + '"]').count(), 0);
    await page.goto(origin + "/#" + route);
    await page.waitForURL(origin + "/#overview");
  }
  assert.equal(await page.locator("[data-node=notarydash-prod]").count(), 0);
  await navigate(page, "services");
  await page.getByText("Compute inventory").waitFor();
  assert.equal(
    await page.getByRole("button", { name: /Set scaling/ }).count(),
    0,
  );
  await navigate(page, "releases");
  await page.getByText("Release history").waitFor();
  assert.equal(
    await page.getByRole("button", { name: /rollback|Run migration/i }).count(),
    0,
  );
  await page.reload();
  await page.getByText("Release history").waitFor();
  assert.match(
    await page.getByLabel("Demo identity").innerText(),
    /Lee · Viewer/,
  );
  assert.deepEqual(errors, []);
});

test("workspace navigation and IAM spacing fit across viewport widths", async (t) => {
  const origin = await startFixture(t, 4806);
  const browser = await startBrowser(t);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = monitorPage(page);
  await page.goto(origin + "/#settings");
  for (const width of [320, 375, 390, 414, 768, 1023, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const nav = page.getByRole("navigation", { name: "Workspace" });
    const trigger = nav.getByRole("button", { name: "Workspace navigation" });
    if (width < 1024) {
      await trigger.waitFor();
      assert.match(await trigger.innerText(), /Profile/);
      const bounds = await trigger.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const main = document.querySelector("main").getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          mainLeft: main.left,
          mainRight: main.right,
          scroll: el.scrollWidth,
          client: el.clientWidth,
          body: document.body.scrollWidth,
          width: innerWidth,
        };
      });
      assert.ok(
        bounds.left >= bounds.mainLeft && bounds.right <= bounds.mainRight,
        JSON.stringify(bounds),
      );
      assert.ok(
        bounds.scroll <= bounds.client + 1 && bounds.body <= bounds.width,
        JSON.stringify(bounds),
      );
      const selected = await trigger.evaluate((el) => {
        const parent = el.getBoundingClientRect();
        const icon = el.querySelector('[data-slot="leadingIcon"]');
        const text = [...el.childNodes].find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        );
        if (
          !icon ||
          !text ||
          getComputedStyle(icon).visibility !== "visible" ||
          getComputedStyle(icon).display === "none" ||
          Number(getComputedStyle(icon).opacity) === 0
        )
          return false;
        const range = document.createRange();
        range.selectNodeContents(text);
        return [
          icon.getBoundingClientRect(),
          range.getBoundingClientRect(),
        ].every(
          (box) =>
            box.width > 0 &&
            box.height > 0 &&
            box.left >= parent.left &&
            box.right <= parent.right &&
            box.top >= parent.top &&
            box.bottom <= parent.bottom,
        );
      });
      assert.equal(selected, true, `selected icon and label at ${width}`);
      await trigger.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await menu.waitFor();
      for (const route of Object.keys(destinations))
        assert.equal(
          await menu.locator('[href="#' + route + '"]').count(),
          1,
          route,
        );
      const menuBounds = await menu.evaluate((element) => {
        const menuRect = element.getBoundingClientRect();
        const failures = [];
        if (
          menuRect.left < 0 ||
          menuRect.right > innerWidth ||
          element.scrollWidth > element.clientWidth + 1
        )
          failures.push("menu");
        for (const item of element.querySelectorAll('[href^="#"]')) {
          const rect = item.getBoundingClientRect();
          for (const selector of [
            '[data-slot="itemLeadingIcon"]',
            '[data-slot="itemLabel"]',
          ]) {
            const child = item.querySelector(selector);
            if (!child) {
              failures.push(selector + " missing");
              continue;
            }
            const box = child.getBoundingClientRect();
            if (
              !box.width ||
              !box.height ||
              box.left < rect.left ||
              box.right > rect.right ||
              box.top < rect.top ||
              box.bottom > rect.bottom ||
              child.scrollWidth > child.clientWidth + 1 ||
              getComputedStyle(child).visibility !== "visible"
            )
              failures.push(item.textContent.trim() + " " + selector);
          }
          if (
            rect.left < menuRect.left - 1 ||
            rect.right > menuRect.right + 1 ||
            item.scrollWidth > item.clientWidth + 1
          )
            failures.push(item.textContent.trim());
          for (const child of item.querySelectorAll("span, svg")) {
            const box = child.getBoundingClientRect();
            if (
              box.width &&
              (box.left < rect.left - 1 || box.right > rect.right + 1)
            )
              failures.push(item.textContent.trim() + " child");
          }
        }
        return failures;
      });
      assert.deepEqual(menuBounds, [], `menu bounds at ${width}`);
      await page.keyboard.press("Escape");
    } else {
      await trigger.waitFor({ state: "hidden" });
      assert.equal(await nav.locator('a[href^="#"]').count(), Object.keys(destinations).length);
    }
    const button = page.getByRole("button", {
      name: "Check fixture permissions",
    });
    await button.click();
    const result = page.getByRole("status");
    await result.getByText("Granted", { exact: true }).first().waitFor();
    const spacing = await button.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const before = el.previousElementSibling.getBoundingClientRect();
      const after = el.nextElementSibling.getBoundingClientRect();
      return [rect.top - before.bottom, after.top - rect.bottom];
    });
    assert.ok(
      spacing.every((gap) => gap >= 8),
      JSON.stringify({ width, spacing }),
    );
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole("button", { name: "Workspace navigation" }).waitFor();
  async function keyboardNavigate(route) {
    const trigger = page.getByRole("button", { name: "Workspace navigation" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await menu.waitFor();
    for (let i = 0; i < 12; i++) {
      if (
        await page.evaluate(
          (hash) => document.activeElement?.getAttribute("href") === "#" + hash,
          route,
        )
      )
        break;
      await page.keyboard.press("ArrowDown");
    }
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("href")),
      "#" + route,
    );
    await page.keyboard.press("Enter");
    await page.waitForURL("**/#" + route);
  }
  for (const route of Object.keys(destinations)) {
    await keyboardNavigate(route);
    await page
      .getByRole("heading", { name: new RegExp(destinations[route]) })
      .first()
      .waitFor();
  }
  await choose(page, "Demo identity", "Lee · Viewer");
  await page.getByRole("button", { name: "Workspace navigation" }).waitFor();
  const viewerTrigger = page.getByRole("button", {
    name: "Workspace navigation",
  });
  await viewerTrigger.click();
  const viewerMenu = page.getByRole("menu");
  await viewerMenu.waitFor();
  assert.deepEqual(
    (
      await viewerMenu
        .locator('a[href^="#"]')
        .evaluateAll((links) => links.map((link) => link.getAttribute("href")))
    ).sort(),
    ["#overview", "#services", "#monitoring", "#releases", "#settings"].sort(),
  );
  await page.keyboard.press("Escape");
  for (const route of [
    "overview",
    "services",
    "monitoring",
    "releases",
    "settings",
  ]) {
    await keyboardNavigate(route);
    await page
      .getByRole("heading", { name: new RegExp(destinations[route]) })
      .first()
      .waitFor();
  }
  assert.deepEqual(errors, []);
});
test("the wide sidebar collapses to a labelled icon rail and remembers it", async (t) => {
  const origin = await startFixture(t, 4792);
  const browser = await startBrowser(t);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors = monitorPage(page);
  await page.goto(origin + "/#jobs");
  const nav = page.getByRole("navigation", { name: "Workspace" });
  const sidebar = page.locator("#dashboard-sidebar-workspace");
  const main = page.locator("main").first();
  const panelWidth = () => main.evaluate((el) => el.getBoundingClientRect().width);
  await nav.locator('[aria-current="page"][href="#jobs"]').waitFor();
  const expandedWidth = await panelWidth();
  assert.equal(Math.round((await sidebar.boundingBox()).width), 215);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
  assert.equal(Math.round((await sidebar.boundingBox()).width), 68);
  assert.equal(await sidebar.getByText("Built", { exact: false }).count(), 0);
  assert.equal(await nav.getByText("Admin", { exact: true }).count(), 0);
  assert.equal(
    await nav.locator('a[href^="#"]').count(),
    Object.keys(destinations).length,
  );
  // The panel only gains the rail's freed width; nothing else moves.
  const grown = (await panelWidth()) - expandedWidth;
  assert.ok(grown >= 0 && grown <= 215 - 68, "panel grew by " + grown);
  await nav.locator('[href="#services"]').hover();
  await page.getByRole("tooltip").getByText("Compute").waitFor();
  await checkView(page, "collapsed sidebar");
  await page.reload();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("button", { name: "Collapse sidebar" }).waitFor();
  assert.equal(Math.round((await sidebar.boundingBox()).width), 215);
  await page.reload();
  await sidebar.getByText("Built", { exact: false }).waitFor();
  assert.deepEqual(errors, []);
});
