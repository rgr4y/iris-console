import test from "node:test";
import assert from "node:assert/strict";
import { catalog, effective, people, sets } from "../server/policy.js";
import {
  choose,
  monitorPage,
  navigate,
  startBrowser,
  startFixture,
} from "./helpers/fixture.js";

const iamDescriptions = {
  "run.services.get": "View a Google Cloud Run service and its configuration.",
  "run.services.update":
    "Update a Google Cloud Run service and its configuration.",
  "run.revisions.list": "List revisions of a Google Cloud Run service.",
};

const hint = (scope, permission) =>
  scope.getByRole("button", { name: "About " + permission, exact: true });

async function seeTooltip(page, description) {
  const tooltip = page
    .locator('[role="tooltip"]')
    .filter({ hasText: description })
    .locator("..");
  await tooltip.waitFor();
  assert.equal(
    await tooltip.locator('[data-slot="text"]').textContent(),
    description,
  );
  return tooltip;
}

async function hoverHelp(page, scope, key, description = catalog[key]) {
  console.log("Checking hover help for " + key);
  const text = scope.getByText(key, { exact: true });
  await text.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await page.locator('[role="tooltip"]').waitFor({ state: "hidden" });
  await text.hover();
  await seeTooltip(page, description);
}

async function session(origin, actor) {
  const response = await fetch(origin + "/api/session", {
    headers: { "X-Iris-Demo-Actor": actor },
  });
  assert.equal(response.status, 200, actor);
  return response.json();
}

function expectedHelp(keys) {
  return Object.fromEntries(keys.map((key) => [key, catalog[key]]));
}

test("session permission descriptions match effective rights without exposing role policy", async (t) => {
  const origin = await startFixture(t, 49240);
  for (const person of people) {
    const state = await session(origin, person.id);
    const expected = effective(person);
    assert.deepEqual(
      state.permissions.toSorted(),
      expected.toSorted(),
      person.id,
    );
    assert.deepEqual(state.permissionHelp, expectedHelp(expected), person.id);
    if (!expected.includes("access.read")) {
      for (const field of ["catalog", "users", "sets"]) {
        assert(!Object.hasOwn(state, field), person.id + " exposed " + field);
      }
    }
  }

  const previous = await session(origin, "alex");
  const admin = await session(origin, "admin");
  const response = await fetch(origin + "/api/access/alex", {
    method: "PATCH",
    headers: {
      "X-Iris-Demo-Actor": "admin",
      "Content-Type": "application/json",
      "If-Match": String(admin.version),
    },
    body: JSON.stringify({
      sets: ["Observer"],
      grants: ["compute.scale"],
      denies: ["compute.read"],
    }),
  });
  assert.equal(response.status, 200, await response.text());
  const changed = await session(origin, "alex");
  assert(changed.version > previous.version);
  assert.deepEqual(
    changed.permissionHelp,
    expectedHelp(["metrics.read", "releases.read", "compute.scale"]),
  );
  assert.deepEqual(
    (await session(origin, "lee")).permissionHelp,
    expectedHelp(sets.Observer),
  );
});

test("desktop permission help follows Settings, Access, review, IAM, and identity changes", async (t) => {
  const origin = await startFixture(t, 49241);
  const browser = await startBrowser(t);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
  });
  const errors = monitorPage(page);
  await page.goto(origin + "/#settings");
  await page.getByRole("heading", { name: "Effective permissions" }).waitFor();
  for (const key of Object.keys(catalog)) {
    await hoverHelp(page, page, key);
  }

  const keyboardKey = "compute.read";
  await page.mouse.move(0, 0);
  await hint(page, "metrics.read").focus();
  await page.keyboard.press("Tab");
  assert(
    await hint(page, keyboardKey).evaluate(
      (button) => button === document.activeElement,
    ),
  );
  const keyboardTip = await seeTooltip(page, catalog[keyboardKey]);
  await page.keyboard.press("Escape");
  await keyboardTip.waitFor({ state: "hidden" });
  assert(
    await hint(page, keyboardKey).evaluate(
      (button) => button === document.activeElement,
    ),
  );

  await page.keyboard.press("Enter");
  const keyboardPopup = page
    .getByRole("dialog")
    .getByText(catalog[keyboardKey], { exact: true });
  await keyboardPopup.waitFor();
  await page.keyboard.press("Escape");
  await keyboardPopup.waitFor({ state: "hidden" });

  await page.getByRole("button", { name: "Check fixture permissions" }).click();
  for (const [key, description] of Object.entries(iamDescriptions)) {
    await hoverHelp(page, page, key, description);
  }

  await navigate(page, "access");
  const table = page.getByRole("table");
  for (const key of Object.keys(catalog)) {
    await hoverHelp(page, table, key);
  }

  const setCard = page
    .getByRole("heading", { name: "Permission sets" })
    .locator("..");
  for (const [name, keys] of Object.entries(sets)) {
    const set = setCard
      .locator("div")
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({ has: hint(page, keys[0]) })
      .last();
    for (const key of keys) {
      await hoverHelp(page, set, key);
    }
  }

  await page.getByRole("button", { name: /Rob · Admin/ }).click();
  assert(
    await page
      .getByRole("combobox", { name: "Override for compute.scale" })
      .isDisabled(),
  );
  await hoverHelp(page, table, "compute.scale");
  await page.getByRole("button", { name: /Alex · Developer/ }).click();
  await page
    .getByRole("combobox", { name: "Override for secrets.edit" })
    .click();
  assert(
    await page.getByRole("option", { name: "Grant", exact: true }).isDisabled(),
  );
  await page.keyboard.press("Escape");
  await hoverHelp(page, table, "secrets.edit");

  const review = page.getByRole("button", { name: "Review changes" });
  const dialog = page.getByRole("dialog", { name: "Review permissions" });
  const initial = await session(origin, "alex");
  await choose(page, "Override for compute.scale", "Grant");
  await review.click();
  await hoverHelp(
    page,
    dialog.getByRole("heading", { name: "Gains access" }).locator(".."),
    "compute.scale",
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Discard", exact: true }).click();

  await page.getByRole("checkbox", { name: /^Capacity/ }).check();
  await choose(page, "Override for compute.read", "Deny");
  await review.click();
  for (const [heading, key] of [
    ["Gains access", "compute.scale"],
    ["Loses access", "compute.read"],
  ]) {
    const change = dialog.getByRole("heading", { name: heading }).locator("..");
    await hoverHelp(page, change, key);
  }
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await session(origin, "alex"), initial);

  await navigate(page, "settings");
  await hoverHelp(page, page, "secrets.edit");
  if (process.env.IRIS_PERMISSION_HELP_SCREENSHOT) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: process.env.IRIS_PERMISSION_HELP_SCREENSHOT,
    });
  }
  await choose(page, "Demo identity", "Lee · Viewer");
  await page
    .getByText("Testing the simulated IAM ceiling for lee.", { exact: true })
    .waitFor();
  await page.getByRole("tooltip").waitFor({ state: "hidden" });
  assert.equal(await hint(page, "secrets.edit").count(), 0);
  assert.equal(await hint(page, "run.services.update").count(), 0);
  const buttons = page.getByRole("button", { name: /^About / });
  assert.deepEqual(
    (
      await buttons.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("aria-label")),
      )
    ).toSorted(),
    sets.Observer.map((key) => "About " + key).toSorted(),
  );
  for (const key of sets.Observer) {
    await hoverHelp(page, page, key);
  }
  await page.getByRole("button", { name: "Check fixture permissions" }).click();
  const update = hint(page, "run.services.update");
  const result = update.locator("xpath=ancestor::div[1]");
  await result.getByText("Not returned", { exact: true }).waitFor();
  await hoverHelp(
    page,
    page,
    "run.services.update",
    iamDescriptions["run.services.update"],
  );
  assert.deepEqual(errors, []);
});

test("touch users can open and dismiss permission help", async (t) => {
  const origin = await startFixture(t, 49242);
  const browser = await startBrowser(t);
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors = monitorPage(page);
  await page.goto(origin + "/#settings");
  await hint(page, "metrics.read").tap();
  const popup = page
    .getByRole("dialog")
    .getByText(catalog["metrics.read"], { exact: true });
  await popup.waitFor();
  const bounds = await popup.boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert(bounds.y >= 0 && bounds.y + bounds.height <= 844);
  await page.getByRole("heading", { name: "Effective permissions" }).tap();
  await popup.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});
