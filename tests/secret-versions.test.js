import test from "node:test";
import assert from "node:assert/strict";
import {
  choose,
  monitorPage,
  startBrowser,
  startFixture,
} from "./helpers/fixture.js";

const id = "notarydash-prod-dotenv";
const secret = "/api/secrets/" + id;
const syntheticMarker = "IRIS_SYNTHETIC_VERSION";
const newValue = "  " + syntheticMarker + "=1  \n\nVALUE=  preserved  \n";
const bindings = [
  { resource: "notarydash-migrate", kind: "Job", version: "latest" },
  { resource: "notarydash-queue", kind: "Worker", version: 26 },
  { resource: "notarydash-scheduler", kind: "Worker", version: 25 },
  { resource: "notarydash-web", kind: "Service", version: 26 },
];

const session = "/api/session";
const expectedPins = (data) =>
  assert.deepEqual(
    [...data.bindings].sort((a, b) => a.resource.localeCompare(b.resource)),
    bindings,
  );

async function call(
  base,
  path,
  {
    status = 200,
    actor = "admin",
    data,
    match,
    method = data ? "POST" : "GET",
  } = {},
) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "X-Iris-Demo-Actor": actor,
      ...(data && { "Content-Type": "application/json" }),
      ...(match !== undefined && { "If-Match": String(match) }),
    },
    body: data && JSON.stringify(data),
  });
  assert.equal(response.status, status, method + " " + path + " as " + actor);
  const text = await response.text();
  if (!path.endsWith("/reveal") || status !== 200) {
    assert.equal(text.includes(syntheticMarker), false, path);
    assert.equal(text.includes("APP_ENV=fixture"), false, path);
  }
  return JSON.parse(text);
}

test("fixture secret creation preserves the exact value and every existing pin", async (t) => {
  const base = await startFixture(t, 49230);
  const before = await call(base, session);
  const initial = await call(base, secret);
  assert.equal(initial.id, id);
  assert.equal(initial.version, 26);
  assert.equal(initial.complete, true);
  assert.deepEqual(initial.versions, [26, 25]);
  assert.equal("value" in initial, false);
  expectedPins(initial);

  async function reveal(version) {
    const result = await call(base, secret + "/reveal", { data: { version } });
    assert.equal(result.version, version);
    assert.equal(typeof result.value, "string");
    return result.value;
  }

  const old = await reveal(25);
  const original = await reveal(26);
  assert.notEqual(old, original);
  const create = (options = {}) =>
    call(base, secret + "/versions", {
      data: { baseVersion: 26, value: newValue, confirm: true },
      match: before.version,
      ...options,
    });

  for (const actor of ["alex", "sam", "lee"]) {
    const role = await call(base, session, { actor });
    assert.equal(role.permissions.includes("secrets.reveal"), false);
    assert.equal(role.permissions.includes("secrets.edit"), false);
    await call(base, secret + "/reveal", {
      data: { version: 26 },
      status: 403,
      actor,
    });
    await create({ actor, status: 403 });
  }

  await call(base, "/api/access/sam", {
    method: "PATCH",
    match: before.version,
    data: {
      sets: ["Observer", "Diagnostics", "Maintenance"],
      grants: [],
      denies: [],
    },
  });
  const updatedMatch = (await call(base, session)).version;
  assert.equal((await call(base, secret, { actor: "sam" })).version, 26);
  await call(base, secret + "/reveal", {
    data: { version: 26 },
    status: 403,
    actor: "sam",
  });
  await create({ actor: "sam", match: updatedMatch, status: 403 });

  await create({ status: 409 });
  await create({
    match: updatedMatch,
    status: 400,
    data: { baseVersion: 26, value: newValue, confirm: false },
  });
  await create({
    match: updatedMatch,
    status: 409,
    data: { baseVersion: 25, value: newValue, confirm: true },
  });
  await create({
    match: updatedMatch,
    status: 409,
    data: { baseVersion: 26, value: original, confirm: true },
  });
  assert.deepEqual(await call(base, secret), initial);

  const created = await create({ match: updatedMatch });
  assert.deepEqual(created, {
    ...initial,
    version: 27,
    versions: [27, 26, 25],
  });
  expectedPins(created);
  assert.equal(await reveal(27), newValue);
  assert.equal(await reveal(26), original);
  assert.equal(await reveal(25), old);

  await create({ match: updatedMatch, status: 409 });
  const after = await call(base, session);
  assert.equal(after.version, updatedMatch + 1);
  await create({ match: after.version, status: 409 });
  assert.deepEqual(await call(base, secret), created);
  assert.equal(JSON.stringify(after.audit).includes(syntheticMarker), false);
});

test("secret endpoints reject IAM live mode with a local-only provider double", async (t) => {
  const base = await startFixture(t, 49231, {
    liveToken: "synthetic-only",
    preload:
      'globalThis.fetch = async () => { throw Error("Unexpected provider request") }',
  });
  assert.equal((await call(base, session)).iamMode, "google");
  const browser = await startBrowser(t, process.env.IRIS_BROWSER);
  const page = await browser.newPage();
  await page.goto(base + "/#storage");
  await page.getByText(id, { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Edit secret " + id }).count(),
    0,
  );
  await call(base, secret, { status: 403 });
  await call(base, secret + "/reveal", { status: 403, data: { version: 26 } });
  await call(base, secret + "/versions", {
    status: 403,
    match: 1,
    data: { baseVersion: 26, value: newValue, confirm: true },
  });
});

for (const [port, width] of [
  [49232, 390],
  [49233, 1440],
]) {
  test("protected CodeMirror version flow at " + width + "px", async (t) => {
    const base = await startFixture(t, port);
    const browser = await startBrowser(t, process.env.IRIS_BROWSER);
    const colorScheme = width === 390 ? "light" : "dark";
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme,
    });
    const errors = monitorPage(page);
    const storage = base + "/#storage";
    const edit = page
      .getByRole("button", { name: "Edit secret " + id, exact: true })
      .first();
    const dialog = page.getByRole("dialog", { name: "Edit secret" });
    const load = dialog.getByRole("button", { name: "Load test value" });
    const review = dialog.getByRole("button", { name: "Review new version" });
    const create = dialog.getByRole("button", { name: "Create new version" });
    const editor = dialog.getByRole("textbox", { name: "Secret test value" });
    const scroller = dialog.locator(".cm-scroller");
    const requests = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith(secret)) {
        requests.push({ method: request.method(), url });
      }
    });

    await page.goto(storage);
    const theme = page.locator("html." + colorScheme);
    await page.getByLabel("Toggle color mode").waitFor();
    if (!(await theme.count()))
      await page.getByLabel("Toggle color mode").click();
    await theme.waitFor();
    await page.getByText(id, { exact: true }).waitFor();
    await edit.click();
    const bindingGroup = (heading) =>
      dialog
        .getByText(heading, { exact: true })
        .locator("xpath=following-sibling::*[1]");
    const pins = bindingGroup("Pinned to v26");
    const other = bindingGroup("Latest and older bindings");
    const pinnedLabels = [
      "Service: notarydash-web (v26)",
      "Worker: notarydash-queue (v26)",
    ];
    const assertV26Pins = async () => {
      assert.deepEqual(
        (await pins.getByRole("listitem").allTextContents()).sort(),
        pinnedLabels,
      );
    };
    await pins.waitFor();
    await assertV26Pins();
    assert.deepEqual(
      (await other.getByRole("listitem").allTextContents()).sort(),
      [
        "Job: notarydash-migrate (latest)",
        "Worker: notarydash-scheduler (v25)",
      ],
    );
    assert.equal(await editor.count(), 0);
    assert.equal(
      requests.some(({ url }) => url.pathname.endsWith("/reveal")),
      false,
    );
    await load.click();
    await editor.waitFor();
    assert.match(await editor.innerText(), /APP_ENV=fixture/);
    await editor.press("ControlOrMeta+a");
    await page.keyboard.insertText(newValue);
    await review.click();
    await create.waitFor();
    assert.equal((await dialog.innerText()).includes(syntheticMarker), false);
    assert.equal((await call(base, secret)).version, 26);
    await dialog
      .getByRole("button", { name: "Back", exact: true })
      .press("Enter");
    await editor.waitFor();
    assert.ok((await editor.innerText()).includes(syntheticMarker));
    await review.press("Enter");
    await create.waitFor();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await page.content()).includes(syntheticMarker), false);
    assert.equal((await call(base, secret)).version, 26);
    assert.equal(
      requests.some(({ url }) => url.pathname.endsWith("/versions")),
      false,
    );

    await edit.click();
    await dialog.waitFor();
    assert.equal(await editor.count(), 0);
    await load.click();
    await editor.waitFor();
    const smallHeight = await scroller.evaluate((el) => el.clientHeight);
    const longLine = `  ${syntheticMarker}=${"x".repeat(300)}  `;
    const largeValue = longLine + "\n" + "Y=  x  \n".repeat(90);
    await editor.press("ControlOrMeta+a");
    await page.keyboard.insertText(largeValue);
    await page.waitForFunction(
      (height) => document.querySelector(".cm-scroller").clientHeight > height,
      smallHeight,
    );

    const layout = await scroller.evaluate((el) => {
      const modal = el.closest('[role="dialog"]');
      return {
        editorHeight: el.clientHeight,
        editorContentHeight: el.scrollHeight,
        editorWidth: el.clientWidth,
        editorContentWidth: el.scrollWidth,
        overflowY: getComputedStyle(el).overflowY,
        overflowX: getComputedStyle(el).overflowX,
        dialogHeight: modal.getBoundingClientRect().height,
        pageWidth: document.documentElement.scrollWidth,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
      };
    });
    assert.ok(layout.editorContentHeight > layout.editorHeight);
    assert.match(layout.overflowY, /^(auto|scroll)$/);
    assert.ok(layout.editorContentWidth > layout.editorWidth);
    assert.match(layout.overflowX, /^(auto|scroll)$/);
    assert.ok(layout.editorHeight < layout.dialogHeight);
    assert.ok(layout.dialogHeight <= layout.viewportHeight);
    assert.ok(layout.pageWidth <= layout.viewportWidth);
    await editor.press("ControlOrMeta+End");
    assert.ok(await scroller.evaluate((el) => el.scrollTop > 0));

    await review.click();
    await dialog.getByText(/^Create v27 from v26\?/).waitFor();
    assert.equal((await page.content()).includes(syntheticMarker), false);
    assert.equal((await call(base, secret)).version, 26);
    await create.click();
    await page
      .getByText("Readback complete. Current version: v27.", { exact: true })
      .waitFor();
    await assertV26Pins();
    assert.equal(await editor.count(), 0);
    assert.equal((await page.content()).includes(syntheticMarker), false);
    const readback = await call(base, secret + "/reveal", {
      data: { version: 27 },
    });
    assert.equal(readback.value, largeValue);
    const after = await call(base, secret);
    assert.equal(after.version, 27);
    expectedPins(after);
    const audit = await call(base, session);
    assert.equal(JSON.stringify(audit.audit).includes(syntheticMarker), false);
    assert.ok(
      requests.every(({ url }) => !url.search.includes(syntheticMarker)),
    );
    const stored = await page.evaluate(() => [
      ...Object.values(localStorage),
      ...Object.values(sessionStorage),
    ]);
    assert.equal(
      stored.some((value) => value.includes(syntheticMarker)),
      false,
    );
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    if (width === 1440) {
      const refreshed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === session && response.ok(),
      );
      await edit.click();
      await dialog.getByText("Current version: v27", { exact: true }).waitFor();
      await load.click();
      await editor.waitFor();
      await editor.press("ControlOrMeta+a");
      await page.keyboard.insertText(newValue);
      await review.click();
      await create.click();
      await dialog
        .getByText("Readback complete. Current version: v28.", { exact: true })
        .waitFor();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await refreshed;
      await call(base, "/api/access/sam", {
        method: "PATCH",
        match: audit.version + 1,
        data: {
          sets: ["Observer", "Diagnostics", "Maintenance"],
          grants: [],
          denies: [],
        },
      });
      await choose(page, "Demo identity", "Sam · Operator");
      await page
        .getByRole("combobox", { name: "Demo identity" })
        .getByText("Sam · Operator")
        .waitFor();
      await page.getByText(id, { exact: true }).waitFor();
      assert.equal(await edit.count(), 0);
    }
    assert.deepEqual(errors, []);
  });
}
