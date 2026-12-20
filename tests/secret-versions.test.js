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
    const smallWidth = await dialog.evaluate((el) => el.offsetWidth);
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
        dialogWidth: modal.offsetWidth,
        pageWidth: document.documentElement.scrollWidth,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
      };
    });
    assert.ok(layout.editorContentHeight > layout.editorHeight);
    assert.match(layout.overflowY, /^(auto|scroll)$/);
    assert.ok(layout.editorContentWidth > layout.editorWidth);
    if (width === 1440) assert.ok(layout.dialogWidth > smallWidth);
    assert.ok(layout.dialogWidth <= Math.ceil(0.9 * layout.viewportWidth));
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

test("protected CodeMirror preserves loaded line endings through history and save", async (t) => {
  const base = await startFixture(t, 49238);
  const browser = await startBrowser(t, process.env.IRIS_BROWSER);
  const remainder = "\tNEXT=  kept  ";
  const mixed = "\r\n" + remainder + "\nLAST=\r\r\n";
  const cases = [
    { name: "LF with UTF-8 BOM", tail: "\n" + remainder + "\n", bom: "\ufeff" },
    {
      name: "CRLF with a new line",
      tail: "\r\n" + remainder + "\r\n",
      enter: "\r\n",
    },
    // Enough short lines to expose sizing that treats every CR as inline text.
    { name: "lone CR", tail: ("\r" + remainder).repeat(6) + "\r" },
    { name: "mixed breaks restored by undo", tail: mixed, final: "undoDelete" },
    { name: "mixed breaks removed by redo", tail: mixed, final: "redoDelete" },
    {
      name: "mixed terminal breaks restored by grouped undo",
      tail: mixed,
      final: "undoTerminal",
    },
  ];

  for (const { name, tail, bom = "", enter, final } of cases) {
    await t.test(name, async (caseTest) => {
      const current = await call(base, secret);
      // Keep fixture lines short regardless of the length of the test title.
      const firstLine =
        bom + "  " + syntheticMarker + "=é " + current.version + "  ";
      const snapshot = await call(base, session);
      const loaded = firstLine + tail;
      await call(base, secret + "/versions", {
        match: snapshot.version,
        data: { baseVersion: current.version, value: loaded, confirm: true },
      });
      const seededVersion = current.version + 1;
      const savedVersion = seededVersion + 1;
      const page = await browser.newPage();
      caseTest.after(() => page.context().close());
      const errors = monitorPage(page);
      const assertStorageClean = async () => {
        const storage = await page.context().storageState({ indexedDB: true });
        const sessionValues = await page.evaluate(() => ({
          ...sessionStorage,
        }));
        assert.equal(
          JSON.stringify([storage, sessionValues]).includes(syntheticMarker),
          false,
        );
      };
      const dialog = page.getByRole("dialog", { name: "Edit secret" });
      const editor = dialog.getByRole("textbox", { name: "Secret test value" });
      const lines = editor.locator(".cm-line");
      const assertLines = async (value) => {
        assert.deepEqual(
          (await lines.allTextContents()).map((line) =>
            line.replaceAll("\u200b", ""),
          ),
          value.split(/\r\n|\r|\n/),
        );
      };

      await page.goto(base + "/#storage");
      await page
        .getByRole("button", { name: "Edit secret " + id, exact: true })
        .first()
        .click();
      const dialogWidth = () => dialog.evaluate((el) => el.offsetWidth);
      const initialWidth = await dialogWidth();
      await dialog.getByRole("button", { name: "Load test value" }).click();
      const loadError = dialog.getByText(
        /Could not load the test value safely|line endings|carriage returns/i,
      );
      await editor.or(loadError).first().waitFor();
      assert.equal(
        await editor.count(),
        1,
        (await loadError.allTextContents()).join(" "),
      );
      await assertLines(loaded);
      assert.equal(
        await dialogWidth(),
        initialWidth,
        "Loading short lines keeps the editor width",
      );

      // Adjacent keystrokes should be treated as one undoable edit.
      await editor.press("ControlOrMeta+Home");
      await editor.press("End");
      await page.keyboard.type("XY");
      const editedLine = firstLine + "XY";
      let expected = editedLine + tail;
      await assertLines(expected);
      assert.equal(
        await dialogWidth(),
        initialWidth,
        "A short edit must keep the same editor width",
      );
      await editor.press("ControlOrMeta+z");
      await assertLines(loaded);
      assert.equal(
        await dialogWidth(),
        initialWidth,
        "Undo restores the original width",
      );
      await editor.press("ControlOrMeta+Shift+z");
      await assertLines(expected);

      if (enter) {
        await editor.press("Enter");
        expected = editedLine + enter + "  " + tail;
        await assertLines(expected);
        await editor.press("ControlOrMeta+z");
        await assertLines(editedLine + tail);
        await editor.press("ControlOrMeta+Shift+z");
        await assertLines(expected);
      }

      if (final === "undoTerminal") {
        // A single undo must restore both adjacent, but different, line breaks.
        await editor.press("ControlOrMeta+End");
        await page.keyboard.press("Backspace");
        await page.keyboard.press("Backspace");
        await assertLines(expected.slice(0, -3));
        await editor.press("ControlOrMeta+z");
        await assertLines(expected);
      }

      if (final === "undoDelete" || final === "redoDelete") {
        // Join the first two lines by removing their CRLF, then restore it.
        await editor.press("ControlOrMeta+Home");
        await editor.press("End");
        await editor.press("Delete");
        const joined = editedLine + tail.slice(2);
        await assertLines(joined);
        await editor.press("ControlOrMeta+z");
        await assertLines(expected);
        if (final === "redoDelete") {
          await editor.press("ControlOrMeta+Shift+z");
          expected = joined;
          await assertLines(expected);
        }
      }

      await dialog.getByRole("button", { name: "Review new version" }).click();
      const create = dialog.getByRole("button", { name: "Create new version" });
      await create.waitFor();
      await assertStorageClean();
      assert.equal((await page.content()).includes(syntheticMarker), false);
      assert.equal((await call(base, secret)).version, seededVersion);
      await create.click();
      await dialog
        .getByText(
          "Readback complete. Current version: v" + savedVersion + ".",
          { exact: true },
        )
        .waitFor();

      const readback = await call(base, secret + "/reveal", {
        data: { version: savedVersion },
      });
      assert.equal(readback.version, savedVersion);
      assert.ok(
        Buffer.from(readback.value).equals(Buffer.from(expected)),
        "fixture readback must match the expected UTF-8 bytes",
      );
      assert.equal((await page.content()).includes(syntheticMarker), false);
      await assertStorageClean();
      const audit = await call(base, session);
      assert.equal(
        JSON.stringify(audit.audit).includes(syntheticMarker),
        false,
      );
      assert.deepEqual(errors, []);
    });
  }
});
