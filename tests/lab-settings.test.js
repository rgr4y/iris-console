import test from "node:test";
import assert from "node:assert/strict";
import {
  choose,
  monitorPage,
  startBrowser,
  startFixture,
  verifyFormattedJson,
} from "./helpers/fixture.js";

async function openSandbox(page, origin, role) {
  await page.goto(origin);
  await page.getByRole("link", { name: "Open sandbox", exact: true }).click();
  await choose(page, "Simulation role", role);
  await page.getByRole("listbox").waitFor({ state: "hidden" });
}
async function selectDevelopment(page) {
  const selector = page.getByRole("combobox", {
    name: "Environment",
    exact: true,
  });
  await selector.click();
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/lab" && url.searchParams.has("scope");
    }),
    page.getByRole("option", { name: /NotaryDash.*Development/ }).click(),
  ]);
  assert.equal(response.status(), 200);
  const snapshot = await response.json();
  assert.equal(snapshot.scope.id, "nd-dev");
  return snapshot;
}
async function destination(page, title) {
  const locator = page.getByRole("combobox", {
    name: "Sandbox destination",
    exact: true,
  });
  await locator.click();
  await page
    .getByRole("option", { name: new RegExp(" · " + title + "$") })
    .click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
}
async function action(page, name) {
  const button = page.getByRole("button", { name, exact: true });
  if (await button.isVisible()) await button.click();
  else {
    await page
      .getByRole("button", { name: "More actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  }
}

test("mobile structured review preserves long values and clipboard state stays bound to each result", async (t) => {
  const origin = await startFixture(t, 49189);
  const browser = await startBrowser(t);
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const errors = monitorPage(page);
  await page.addInitScript(() => {
    const clipboard = { mode: "allow", writes: [], settle: null };
    Object.defineProperty(window, "fixtureClipboard", { value: clipboard });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText(value) {
          if (clipboard.mode === "deny")
            return Promise.reject(
              new DOMException("Denied by the test browser", "NotAllowedError"),
            );
          if (clipboard.mode === "pending")
            return new Promise((resolve) => {
              clipboard.settle = resolve;
            });
          clipboard.writes.push(value);
          return Promise.resolve();
        },
      },
    });
  });
  await openSandbox(page, origin, "Operator");
  await selectDevelopment(page);
  await destination(page, "Deployments");
  const review = page.getByRole("dialog", { name: "Review change" });
  const result = page.getByRole("dialog", { name: "Result" });
  const longId = "fixture-" + "0123456789abcdef".repeat(25);
  let baseline;
  await page.route(
    "**/api/lab/review",
    async (route) => {
      if (route.request().postDataJSON().action !== "start-deployment")
        return route.continue();
      const response = await route.fetch();
      baseline = await response.json();
      const draft = {
        ...baseline,
        target: longId,
        changes: {
          ...baseline.changes,
          "Intended settings": {
            ...baseline.changes["Intended settings"],
            "Fixture identifier": longId,
            attempts: 2,
            enabled: true,
            override: null,
          },
        },
      };
      await route.fulfill({ response, json: draft });
    },
    { times: 1 },
  );
  await action(page, "Deploy");
  await review
    .getByRole("button", { name: "Review change", exact: true })
    .click();
  const confirm = review.getByRole("button", { name: "Confirm", exact: true });
  const cancel = review.getByRole("button", { name: "Cancel", exact: true });
  await confirm.waitFor();
  const settings = review.locator('pre[aria-label="Formatted JSON response"]');
  assert.ok(await settings.count() >= 2);
  assert.deepEqual(
    await verifyFormattedJson(review),
    baseline.changes["Applied settings"],
  );
  assert.deepEqual(await verifyFormattedJson(review, 1), {
    ...baseline.changes["Intended settings"],
    "Fixture identifier": longId,
    attempts: 2,
    enabled: true,
    override: null,
  });
  const reviewBody = review.locator('[data-slot="body"]');
  const dims = await reviewBody.evaluate((el) => ({
    width: document.documentElement.scrollWidth,
    horizontalOverflow: el.scrollWidth - el.clientWidth,
    verticalOverflow: el.scrollHeight - el.clientHeight,
  }));
  assert.equal(dims.width, 390);
  assert.ok(dims.horizontalOverflow <= 1);
  assert.ok(dims.verticalOverflow > 0);
  for (const scroll of [0, 10000]) {
    await reviewBody.evaluate((el, top) => el.scrollTo({ top }), scroll);
    for (const control of [confirm, cancel]) {
      const rect = await control.boundingBox();
      assert.ok(
        rect &&
          rect.y >= 0 &&
          rect.y + rect.height <= 844 &&
          rect.x >= 0 &&
          rect.x + rect.width <= 390,
      );
    }
  }
  await cancel.click();
  await review.waitFor({ state: "hidden" });
  console.log(
    "Verified highlighted deploy settings and the fixed mobile footer with a long identifier",
  );

  async function inspectRelease() {
    await action(page, "Inspect release");
    await review.getByRole("button", { name: "Inspect", exact: true }).click();
    await result
      .getByRole("heading", { name: "Release details", exact: true })
      .waitFor();
  }
  const copyId = result.getByRole("button", {
    name: "Copy release ID",
    exact: true,
  });
  const copyLogs = result.getByRole("button", {
    name: "Copy redacted logs",
    exact: true,
  });
  await inspectRelease();
  await copyId.click();
  await result
    .getByRole("status")
    .getByText("Copy release ID: copied", { exact: true })
    .waitFor();
  const copied = await page.evaluate(() => window.fixtureClipboard.writes[0]);
  await result.getByText("Revision: " + copied, { exact: true }).waitFor();
  await page.evaluate(() => {
    window.fixtureClipboard.mode = "deny";
  });
  await copyLogs.click();
  await result
    .getByRole("status")
    .getByText("Copy redacted logs: could not copy", { exact: true })
    .waitFor();
  await page.evaluate(() => {
    window.fixtureClipboard.mode = "pending";
  });
  await copyId.click();
  await page.waitForFunction(
    () => typeof window.fixtureClipboard.settle === "function",
  );
  await page.keyboard.press("Escape");
  await result.waitFor({ state: "hidden" });
  await action(page, "Inspect commit");
  await review.getByRole("button", { name: "Inspect", exact: true }).click();
  await result
    .getByRole("heading", { name: "Commit details", exact: true })
    .waitFor();
  assert.equal(await result.getByRole("status").count(), 0);
  await page.evaluate(async () => {
    window.fixtureClipboard.settle();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  assert.equal(await result.getByRole("status").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Verified copy success, permission denial, and discarded late clipboard feedback",
  );
});

test("an accepted development invitation never grants the member access to production", async (t) => {
  const origin = await startFixture(t, 49189);
  const browser = await startBrowser(t);
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const errors = monitorPage(page);
  await openSandbox(page, origin, "Admin");
  const admin = await selectDevelopment(page);
  assert.ok(
    admin.views.some(({ id }) => id === "members"),
    "The fixture build must include the Members view",
  );
  await destination(page, "Members");
  const review = page.getByRole("dialog", { name: "Review change" });
  const result = page.getByRole("dialog", { name: "Result" });

  async function confirmAction(name, id, title) {
    await action(page, name);
    const [request] = await Promise.all([
      page.waitForRequest(
        (request) =>
          request.url() === origin + "/api/lab/review" &&
          request.postDataJSON()?.action === id,
      ),
      review
        .getByRole("button", { name: "Review change", exact: true })
        .click(),
    ]);
    await review.getByRole("button", { name: "Confirm", exact: true }).click();
    await result.getByRole("heading", { name: title, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await result.waitFor({ state: "hidden" });
    return request.postDataJSON();
  }

  const invite = await confirmAction(
    "Invite member",
    "invite-member",
    "Invitation pending",
  );
  assert.equal(invite.values.email, "developer@company.test");
  assert.equal(invite.scope, "nd-dev");
  const accept = await confirmAction(
    "Respond to invitation",
    "respond-invitation",
    "Membership activated",
  );
  assert.equal(accept.values.decision, "Accept");
  assert.match(accept.values.member, /^member-/);

  await page
    .getByRole("button", { name: "Change role or environment", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Simulation role", exact: true })
    .click();
  await page
    .getByRole("option", { name: /^developer@company\.test\b/ })
    .click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  const environment = page.getByRole("combobox", {
    name: "Environment",
    exact: true,
  });
  await environment.click();
  const options = page.getByRole("option");
  assert.equal(await options.count(), 1);
  assert.match(await options.first().innerText(), /Development/);
  await page.keyboard.press("Escape");
  const snapshot = await selectDevelopment(page);
  assert.equal(snapshot.role, accept.values.member);
  assert.deepEqual(
    snapshot.scopes.map(({ id }) => id),
    ["nd-dev"],
  );

  const denied = await page.request.get(origin + "/api/lab", {
    params: { role: snapshot.role, scope: "nd-prod" },
    headers: { "X-Iris-Demo-Actor": "admin", "X-Iris-Sandbox": "isolated" },
  });
  assert.equal(denied.status(), 403);
  assert.match(
    (await denied.json()).error.message,
    /scope|environment|access/i,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Verified accepted member isolation in the browser and against the server",
  );
});
