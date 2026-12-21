import assert from "node:assert/strict";
import test from "node:test";
import {
  choose,
  monitorPage,
  startBrowser,
  startFixture,
  revealResourceJson,
} from "./helpers/fixture.js";

async function openSandbox(t, port, title, role = "Admin") {
  const origin = await startFixture(t, port);
  const page = await (
    await startBrowser(t)
  ).newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const errors = monitorPage(page);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const review = page.getByRole("dialog", { name: "Review change" });
  const result = page.getByRole("dialog", { name: "Result", exact: true });
  async function start(name) {
    const open = button(name);
    const other = button("More actions");
    await open.or(other).first().waitFor();
    if (await open.isVisible()) await open.click();
    else {
      await other.click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    }
    await review.waitFor();
  }
  async function submit(title) {
    await review
      .getByRole("button", { name: "Review change", exact: true })
      .click();
    await review.getByRole("button", { name: "Confirm", exact: true }).click();
    await result.getByRole("heading", { name: title, exact: true }).waitFor();
  }
  async function dismiss() {
    await page.keyboard.press("Escape");
    await result.waitFor({ state: "hidden" });
  }
  await page.goto(origin);
  await page.getByRole("link", { name: "Open sandbox", exact: true }).click();
  await choose(page, "Simulation role", role);
  await choose(page, "Environment", /NotaryDash.*Development/);
  await choose(page, "Sandbox destination", new RegExp(" · " + title + "$"));
  await page
    .getByRole("heading", { name: title, exact: true, level: 2 })
    .waitFor();
  return { page, errors, review, result, start, submit, dismiss };
}

test("expanded resource metrics keep the reviewed workload, samples, time window and keyboard focus", async (t) => {
  const { page, errors, review, result, start, dismiss } = await openSandbox(
    t,
    49310,
    "Resource metrics",
    "Viewer",
  );
  const inspect = async (state) => {
    await start("Inspect resource metrics");
    await choose(page, "Resource", "Invoice queue worker");
    await choose(page, "Time window", "24 hours");
    if (state !== "Ready") await choose(page, "Fixture response", state);
    await review.getByRole("button", { name: "Inspect", exact: true }).click();
    await result.waitFor();
  };
  await inspect("Ready");
  const expand = result.getByRole("button", { name: "Expand chart" });
  await expand.waitFor();
  const samples = await result.getByRole("table").innerText();
  assert.match(samples, /71%/);
  assert.match(samples, /91%/);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 870 });
    await expand.press("Enter");
    const full = page.getByRole("dialog", {
      name: "Resource metrics",
      exact: true,
    });
    await full.waitFor();
    const content = await full.innerText();
    assert.match(content, /notarydash/);
    assert.match(content, /invoice-worker/);
    assert.match(content, /24 hours/);
    assert.equal(await full.getByRole("table").innerText(), samples);
    await full
      .getByRole("img", { name: "CPU and memory utilization by sample" })
      .waitFor();
    const close = await full
      .getByRole("button", { name: "Close", exact: true })
      .boundingBox();
    const textEdge = await full
      .getByText("notarydash · us-west1 · Development", { exact: true })
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().right;
      });
    assert.ok(close && textEdge <= close.x + 1);
    assert.ok(
      await full.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    if (process.env.IRIS_MILESTONE_SCREENSHOTS)
      await page.screenshot({
        path: "docs/metrics-expanded-" + width + ".png",
      });
    await page.keyboard.press("Escape");
    await full.waitFor({ state: "hidden" });
    await result.waitFor();
    await page.waitForFunction(() =>
      document.activeElement?.textContent?.includes("Expand chart"),
    );
    assert.equal(await result.getByRole("table").innerText(), samples);
  }
  await dismiss();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const state of [
    "Denied",
    "No data",
    "Delayed",
    "Failed",
    "Zero requests",
  ]) {
    await inspect(state);
    assert.equal(await expand.count(), 0);
    assert.match(await result.innerText(), new RegExp(state, "i"));
    if (state === "Zero requests") assert.match(await result.innerText(), /0%/);
    await dismiss();
  }
  assert.deepEqual(errors, []);
});

test("a failed automatic preview retries, shows its scoped hostname, ignores repeats and cleans up", async (t) => {
  const { page, review, result, start, submit, dismiss, errors } =
    await openSandbox(t, 49311, "Deployments");
  await start("Simulate pull request");
  await choose(page, "Setup outcome", "failed");
  await submit("Preview setup failed");
  await dismiss();
  await start("Retry preview setup");
  await submit("Automatic preview created");
  const hostname = (await result.innerText()).match(
    /https:\/\/pr-64-[\da-f]+\.preview\.example\.test/,
  );
  assert.ok(hostname);
  if (process.env.IRIS_MILESTONE_SCREENSHOTS)
    await page.screenshot({ path: "docs/automatic-preview-390.png" });
  await dismiss();
  await start("Simulate pull request");
  await submit("Event ignored");
  await dismiss();
  await start("Close preview");
  await review
    .getByRole("button", { name: "Review change", exact: true })
    .click();
  await review.getByText("Remove preview", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Confirm", exact: true }).click();
  await result.getByRole("heading", { name: "Pull request closed" }).waitFor();
  await dismiss();
  await page.getByText("Preview removed", { exact: true }).first().waitFor();
  assert.equal(await page.getByText(hostname[0], { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});

test("ambiguous adjacent line breaks stop before secret confirmation and undo restores review", async (t) => {
  const base = await startFixture(t, 49312);
  const id = "notarydash-prod-dotenv";
  const path = "/api/secrets/" + id;
  const actor = { "X-Iris-Demo-Actor": "admin" };
  const session = await fetch(base + "/api/session", { headers: actor }).then(
    (response) => response.json(),
  );
  const meta = await fetch(base + path, { headers: actor }).then((response) =>
    response.json(),
  );
  const seeded = await fetch(base + path + "/versions", {
    method: "POST",
    headers: {
      ...actor,
      "Content-Type": "application/json",
      "If-Match": String(session.version),
    },
    body: JSON.stringify({
      baseVersion: meta.version,
      value: "A\rX\nB",
      confirm: true,
    }),
  });
  assert.ok(seeded.ok);
  const page = await (await startBrowser(t)).newPage();
  const errors = monitorPage(page);
  let writes = 0;
  page.on("request", (request) => {
    if (request.url() === base + path + "/versions") writes++;
  });
  await page.goto(base + "/#storage");
  await page
    .getByRole("button", { name: "Edit secret " + id, exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Edit secret" });
  await dialog.getByRole("button", { name: "Load test value" }).click();
  const editor = dialog.getByRole("textbox", { name: "Secret test value" });
  await editor.press("ControlOrMeta+Home");
  await editor.press("ArrowDown");
  await editor.press("Home");
  await editor.press("Delete");
  const review = dialog.getByRole("button", { name: "Review new version" });
  await review.click();
  await dialog.getByText(/line endings cannot be saved safely/).waitFor();
  const create = dialog.getByRole("button", { name: "Create new version" });
  assert.equal(await create.count(), 0);
  await editor.press("ControlOrMeta+z");
  await review.click();
  await create.waitFor();
  assert.equal(writes, 0);
  assert.deepEqual(errors, []);
});

test("a bad static output leaves the imported portal serving and the pending edit recoverable", async (t) => {
  const { page, errors, review, result, start, submit, dismiss } =
    await openSandbox(t, 49314, "New application");
  const text = (name) => review.getByRole("textbox", { name, exact: true });
  const bar = page.getByRole("region", { name: "Staged deployment" });
  const serving = page.getByText(/^Serving revision: /);
  await start("Import repository");
  await choose(page, "Repository", "notarydash/portal");
  await text("Application name").fill("Customer portal");
  await text("Application root").fill("apps/web");
  await choose(page, "Build runtime", "Node 22");
  await choose(page, "Serving mode", "Static");
  await text("Static output").fill("dist");
  await submit("Environment created");
  await result.getByRole("button", { name: "Open environment" }).click();
  await page
    .getByRole("heading", { name: "Customer portal / Development" })
    .waitFor();
  await choose(page, "Sandbox destination", /Delivery · Deployments$/);
  await start("Deploy");
  await submit("Deployment succeeded");
  await dismiss();
  await page.getByText(/^Serving revision: .+-sim-1$/).waitFor();
  const baseline = await serving.innerText();
  async function stageOutput(output) {
    await start("Configure build");
    await text("Static output directory").fill(output);
    await submit("Build configuration staged");
    await dismiss();
    await bar.getByText(/1 change to deploy/).waitFor();
  }
  await stageOutput("not-built-anywhere");
  const deploy = bar.getByRole("button", { name: "Deploy staged changes" });
  await deploy.click();
  await review
    .getByRole("button", { name: "Review change", exact: true })
    .click();
  await review
    .getByText(/output directory was not produced/i)
    .first()
    .waitFor();
  const applied = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/lab/apply",
  );
  await review.getByRole("button", { name: "Confirm", exact: true }).click();
  const failure = await (await applied).json();
  assert.equal(failure.status, "failed");
  assert.equal(Object.hasOwn(failure, "recordFailure"), false);
  await result
    .getByRole("heading", { name: "Deployment failed", exact: true })
    .waitFor();
  await result.getByText("failed", { exact: true }).waitFor();
  assert.doesNotMatch(
    await result.innerText(),
    /partially completed|verified/i,
  );
  assert.match(
    await result.innerText(),
    /output directory was not produced.+Traffic is unchanged/i,
  );
  if (process.env.IRIS_MILESTONE_SCREENSHOTS)
    await page.screenshot({ path: "docs/build-rejected-390.png" });
  await dismiss();
  assert.equal(await serving.innerText(), baseline);
  await bar.getByText(/1 change to deploy/).waitFor();
  await start("Inspect release");
  await review.getByRole("button", { name: "Inspect", exact: true }).click();
  await result.getByText(/sim-2: build Failed.*traffic 0%/).waitFor();
  await dismiss();
  await stageOutput("dist");
  await deploy.click();
  await submit("Deployment succeeded");
  await dismiss();
  await bar.waitFor({ state: "hidden" });
  await page.getByText(/^Serving revision: .+-sim-3$/).waitFor();
  assert.deepEqual(errors, []);
});

test("package eligibility is rechecked after staging and dependency checks read the selected environment", async (t) => {
  const { page, errors, review, result, start, submit, dismiss } =
    await openSandbox(t, 49315, "Deployments");
  const bar = page.getByRole("region", { name: "Staged deployment" });
  const deploy = bar.getByRole("button", { name: "Deploy staged changes" });
  const serving = page.getByText(/^Serving revision: /);
  const baseline = await serving.innerText();
  async function dependency() {
    await start("Check runtime dependency");
    await review.getByRole("button", { name: "Inspect", exact: true }).click();
    await result.getByRole("heading", { name: "Dependency check" }).waitFor();
    const body = await result.innerText();
    await dismiss();
    return body;
  }
  await start("Simulate dependency push");
  await choose(page, "Package status", "satisfied");
  await submit("Repository refreshed");
  await dismiss();
  assert.match(await dependency(), /Repository dependency is satisfied/i);
  await start("Configure build");
  await choose(page, "Runtime packages", "image-tools");
  await submit("Build configuration staged");
  await dismiss();

  async function eligibility(value) {
    await start("Simulate package eligibility");
    const toggle = review.getByRole("switch", { name: "Package eligible" });
    if ((await toggle.isChecked()) !== value) await toggle.click();
    await submit("Package eligibility updated");
    await dismiss();
  }
  await eligibility(false);
  await bar.getByRole("button", { name: "Review", exact: true }).click();
  await review
    .getByText(/image-tools is not eligible/i)
    .first()
    .waitFor();
  await review.getByRole("button", { name: "Close review" }).click();
  await deploy.click();
  const denied = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/lab/review" &&
      r.request().postDataJSON()?.action === "start-deployment",
  );
  await review
    .getByRole("button", { name: "Review change", exact: true })
    .click();
  assert.equal((await denied).status(), 409);
  await review.waitFor({ state: "hidden" });
  await page
    .getByText(/image-tools is not eligible/i)
    .first()
    .waitFor();
  assert.equal(await serving.innerText(), baseline);
  await bar.getByText(/1 change to deploy/).waitFor();
  const conflictErrors = errors.splice(0);
  assert.ok(
    conflictErrors.length <= 1 &&
      conflictErrors.every((e) => /Failed to load resource.*409/.test(e)),
    JSON.stringify(conflictErrors),
  );
  await eligibility(true);
  await deploy.click();
  await submit("Deployment succeeded");
  await dismiss();
  await bar.waitFor({ state: "hidden" });
  assert.notEqual(await serving.innerText(), baseline);
  await page
    .getByRole("button", { name: "Change role or environment" })
    .click();
  await choose(page, "Environment", /NotaryDash.*Production/);
  await page
    .getByRole("heading", { name: "NotaryDash / Production" })
    .waitFor();
  await choose(page, "Sandbox destination", /Delivery · Deployments$/);
  assert.match(await dependency(), /Feature disabled/i);
  assert.deepEqual(errors, []);
});

test("cache recovery is visible on a new release and does not rewrite earlier path evidence", async (t) => {
  const { page, errors, review, result, start, submit, dismiss } =
    await openSandbox(t, 49316, "Deployments");
  const original = (
    await page.getByText(/^Serving revision: /).innerText()
  ).replace("Serving revision: ", "");
  async function inspect(revision) {
    await start("Inspect release");
    if (revision) await choose(page, "Release", revision);
    await review.getByRole("button", { name: "Inspect", exact: true }).click();
    await result.getByRole("heading", { name: "Release details" }).waitFor();
    const body = await result.innerText();
    assert.ok(
      await result.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    return body;
  }
  const previous = await inspect(original + "-previous");
  assert.match(previous, /Working directory: \/var\/www\/html/);
  await dismiss();
  const current = await inspect(original);
  assert.match(current, /Working directory: \/workspace/);
  assert.match(current, /symlink/i);
  assert.match(current, /\/var\/www\/html\/storage\/cache\.php/);
  assert.match(current, /\/var\/www\/html\/storage\/uploads/);
  assert.match(current, /trace/i);
  assert.match(
    current,
    /\/var\/www\/html\/\[redacted\] → \/workspace\/\[redacted\]/,
  );
  await dismiss();
  await start("Refresh stored paths");
  await submit("Stored path refreshed");
  await dismiss();
  await start("Deploy");
  await submit("Deployment succeeded");
  await dismiss();
  const recovered = await inspect();
  assert.match(recovered, /\/workspace\/storage\/cache\.php/);
  assert.match(recovered, /\/var\/www\/html\/storage\/uploads/);
  assert.match(recovered, /Resolved refreshed cache path/i);
  const evidence = result.getByText(/Resolved refreshed cache path/i).first();
  await evidence.scrollIntoViewIfNeeded();
  if (process.env.IRIS_MILESTONE_SCREENSHOTS)
    await page.screenshot({ path: "docs/cache-recovery-390.png" });
  await dismiss();
  const originalAgain = await inspect(original);
  assert.match(originalAgain, /\/var\/www\/html\/storage\/cache\.php/);
  assert.doesNotMatch(originalAgain, /Resolved refreshed cache path/i);
  await dismiss();
  assert.deepEqual(errors, []);
});

test("Statamic fixture accepts one replica and samples a deployed page only", async (t) => {
  const { page, errors, start, review, submit, result, dismiss } =
    await openSandbox(t, 49323, "New application");
  await start("Import repository");
  await choose(page, "Repository", "examples/statamic");
  await review
    .getByRole("textbox", { name: "Application name", exact: true })
    .fill("Static fixtures");
  await submit("Environment created");
  await result.getByRole("button", { name: "Open environment" }).click();
  await page
    .getByRole("heading", { name: "Static fixtures / Development" })
    .waitFor();
  await choose(page, "Sandbox destination", /Runtime · Web service$/);
  await start("Configure web capacity");
  for (const name of ["Minimum replicas", "Maximum replicas"])
    await review.getByRole("spinbutton", { name }).fill("1");
  await submit("Configuration staged");
  await dismiss();
  await start("Configure Statamic static cache");
  await choose(page, "Page cache strategy", "Statamic full static cache");
  await submit("Configuration staged");
  await dismiss();
  await page.getByRole("button", { name: "Deploy staged changes" }).click();
  await submit("Deployment succeeded");
  await dismiss();

  for (const [title, label] of [
    ["Static file generated", "MISS"],
    ["Static file served", "HIT"],
    ["Dynamic response observed", "Form accepted"],
  ]) {
    await start("Sample Statamic response");
    if (label === "Form accepted")
      await choose(page, "Request", "POST /contact");
    await submit(title);
    await result.getByText(label, { exact: false }).first().waitFor();
    await dismiss();
  }
  await start("Publish fixture content");
  await submit("Static file invalidated");
  await dismiss();
  await start("Sample Statamic response");
  await submit("Static file generated");
  assert.match(await result.innerText(), /MISS/);
  assert.deepEqual(errors, []);
});

test("FIFO queue starts with the selected Horizon worker", async (t) => {
  const { page, errors, start, review, submit, result, dismiss } =
    await openSandbox(t, 49324, "Managed queues");
  await start("Add managed queue");
  await review
    .getByRole("textbox", { name: "Queue name" })
    .fill("payments-fifo");
  await choose(page, "Delivery type", "FIFO");
  await choose(page, "Receiving worker pool", "background");
  await submit("Queue submitted");
  assert.match(await result.innerText(), /payments-fifo/);
  await result
    .getByRole("button", { name: "Reconcile queue", exact: true })
    .click();
  await review.waitFor();
  await submit("Managed queue ready");
  assert.match(
    await result.innerText(),
    /FIFO messages will be routed to background/,
  );
  assert.match(await result.innerText(), /Waiting: 0/);
  await dismiss();
  assert.deepEqual(errors, []);
});

test("one-time web override starts and expires against the sandbox clock", async (t) => {
  const { page, errors, start, submit, review, result, dismiss } =
    await openSandbox(t, 49325, "Schedules");
  await start("Schedule temporary capacity");
  await review
    .getByRole("textbox", { name: "Capacity schedule name" })
    .fill("peak-hour");
  await choose(page, "Timezone", "UTC");
  const date = await review
    .getByLabel("Local date", { exact: true })
    .inputValue();
  await review.getByLabel("Local time", { exact: true }).fill("09:00");
  await review
    .getByRole("spinbutton", { name: "Duration (minutes)" })
    .fill("60");
  await review.getByRole("spinbutton", { name: "Minimum replicas" }).fill("2");
  await review.getByRole("spinbutton", { name: "Maximum replicas" }).fill("5");
  await submit("Capacity schedule saved");
  await dismiss();
  const effective = page
    .getByRole("heading", { name: "Effective compute capacity", exact: true })
    .locator("..");
  const baseline = await effective.innerText();
  for (const [time, active] of [
    ["08:59", 0],
    ["09:00", 1],
    ["09:30", 1],
    ["10:00", 0],
  ]) {
    await start("Advance sandbox schedule clock");
    await review.getByLabel("Local date", { exact: true }).fill(date);
    await review.getByLabel("Local time", { exact: true }).fill(time);
    await submit("Schedule clock advanced");
    assert.ok(
      (await result.innerText()).includes("Active overrides: " + active),
    );
    await dismiss();
    if (active) {
      await effective.getByText("peak-hour", { exact: true }).waitFor();
      await effective.getByText("2–5", { exact: true }).waitFor();
    } else {
      if (time === "10:00")
        await page.getByText("Expired", { exact: true }).first().waitFor();
      assert.equal(await effective.innerText(), baseline);
    }
  }
  assert.deepEqual(errors, []);
});

test("a new east stage omits the same-region cutover destination", async (t) => {
  const { page, errors, start, submit, review, result } = await openSandbox(
    t,
    49326,
    "New application",
  );
  await start("Import repository");
  await choose(page, "Region", "us-east1");
  await review
    .getByRole("textbox", { name: "Application name", exact: true })
    .fill("East portal");
  await submit("Environment created");
  await result.getByRole("button", { name: "Open environment" }).click();
  await page
    .getByRole("heading", { name: "East portal / Development" })
    .waitFor();
  await choose(page, "Sandbox destination", /Delivery · Deployments$/);
  await start("Plan region cutover");
  await review.getByRole("combobox", { name: "Target region" }).click();
  await page.getByRole("option", { name: "us-central1" }).waitFor();
  assert.equal(await page.getByRole("option", { name: "us-east1" }).count(), 0);
  assert.deepEqual(errors, []);
});

test("wildcard DNS changes clear tenant checks and warnings without losing the verified preview base", async (t) => {
  const { page, errors, review, result, start, submit, dismiss } =
    await openSandbox(t, 49327, "Deployments");
  await start("Configure preview automation");
  const wildcard = review.getByRole("switch", {
    name: "Enable one-level wildcard HTTPS",
  });
  if (!(await wildcard.isChecked())) await wildcard.click();
  await submit("Preview rule saved");
  await dismiss();
  await start("Create preview");
  await choose(page, "Open pull request", "42");
  await choose(page, "Wildcard setup", "ready");
  await submit("Preview created");
  await dismiss();
  const previews = page
    .getByRole("heading", { name: "Preview environments", exact: true })
    .locator("..");
  const host = previews.getByText(
    /^https:\/\/pr-42-[a-f0-9]+\.preview\.example\.test$/,
  );
  await host.waitFor();
  const base = await host.innerText();
  async function evidence() {
    await previews
      .getByRole("button", { name: "Details", exact: true })
      .click();
    const details = page.getByRole("dialog", { name: "Details", exact: true });
    const fields = await revealResourceJson(details);
    await page.keyboard.press("Escape");
    await details.waitFor({ state: "hidden" });
    return [
      fields.baseStatus,
      fields.tenant,
      fields.deeperStatus,
      fields.review,
    ];
  }
  for (const target of ["base", "tenant", "deeper"]) {
    await start("Verify preview hostname");
    await choose(page, "Hostname", target);
    await submit("Preview hostname checked");
    assert.match(
      await result.innerText(),
      target === "deeper" ? /Unexpectedly reachable/ : /HTTPS verified/,
    );
    await dismiss();
  }
  assert.deepEqual(await evidence(), [
    "HTTPS verified",
    "HTTPS verified",
    "Unexpectedly reachable",
    "Escalate deeper hostname",
  ]);
  await start("Update wildcard readiness");
  await choose(page, "Hostname state", "failed");
  await submit("Hostname state updated");
  await dismiss();
  await previews.getByText("failed", { exact: true }).waitFor();
  assert.equal(await host.innerText(), base);
  assert.deepEqual(await evidence(), [
    "HTTPS verified",
    "Not checked",
    "Not checked",
    "None",
  ]);
  assert.deepEqual(errors, []);
});

test("resource creation presets preserve scoped values and require explicit approval for sharing", async (t) => {
  const { page, errors, review, start } = await openSandbox(
    t,
    49328,
    "Worker pools",
  );
  const applies = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/lab/apply") {
      applies.push(request.method());
    }
  });
  const scope = page
    .getByRole("heading", {
      name: "NotaryDash / Development",
      exact: true,
    })
    .locator("..");
  const customize = review.getByRole("button", { name: "Customize settings" });
  const reviewChange = review.getByRole("button", {
    name: "Review change",
    exact: true,
  });
  const confirm = review.getByRole("button", { name: "Confirm", exact: true });
  const resourceSettings = review
    .getByText("Resource settings", { exact: true })
    .locator("..");
  const expectCollapsedResources = async (defaults) => {
    assert.equal(await customize.getAttribute("aria-expanded"), "false");
    for (const [label, value] of Object.entries(defaults)) {
      const term = resourceSettings
        .locator("dt")
        .and(resourceSettings.getByText(label, { exact: true }));
      await term.waitFor({ timeout: 3000 });
      const description = term.locator(
        "xpath=following-sibling::*[1][self::dd]",
      );
      await description.waitFor({ timeout: 3000 });
      assert.match(await description.innerText(), value);
    }
  };
  const close = async () => {
    await review.getByRole("button", { name: "Cancel", exact: true }).click();
    await review.waitFor({ state: "hidden" });
    assert.match(await scope.innerText(), /Current scope · Admin/);
  };
  const selectDestination = async (title) => {
    await choose(page, "Sandbox destination", new RegExp(" · " + title + "$"));
  };
  const requestReview = async (action) => {
    const [response] = await Promise.all([
      page.waitForResponse((res) => {
        const request = res.request();
        return (
          new URL(res.url()).pathname === "/api/lab/review" &&
          request.postDataJSON().action === action
        );
      }),
      reviewChange.click(),
    ]);
    assert.equal(response.status(), 200);
    await confirm.waitFor();
    const {
      role,
      scope: targetScope,
      values,
    } = response.request().postDataJSON();
    assert.equal(role, "admin");
    assert.equal(targetScope, "nd-dev");
    return values;
  };

  await start("Add worker pool");
  await customize.waitFor();
  await review
    .getByRole("textbox", { name: "Worker pool name" })
    .fill("preset-worker");
  await review
    .getByRole("combobox", { name: "First process" })
    .getByText("Laravel Horizon")
    .waitFor();
  assert.equal(
    await review.getByRole("combobox", { name: "vCPU" }).isVisible(),
    false,
  );
  assert.deepEqual(await requestReview("runtime-worker-create"), {
    name: "preset-worker",
    cpu: "2",
    memory: "4096",
    min: 1,
    max: 2,
    sleep: false,
    outcome: "ok",
    process: "horizon",
  });
  await close();
  console.log("Reviewed a worker with its hidden resource presets intact");

  await selectDestination("Databases");
  await start("Create instance");
  await review
    .getByRole("textbox", { name: "Instance name" })
    .fill("fixture-postgres");
  await customize.click();
  const minimum = review.getByRole("spinbutton", {
    name: "Minimum compute units",
  });
  assert.equal(await minimum.isVisible(), false);
  await choose(page, "Engine", "Serverless Postgres");
  await minimum.fill("2");
  await customize.click();
  assert.equal(await minimum.isVisible(), false);
  await customize.click();
  assert.equal(await minimum.inputValue(), "2");
  await customize.click();
  const database = await requestReview("db-new");
  assert.equal(database.engine, "Serverless Postgres");
  assert.equal(database.minimum, 2);
  assert.equal(database.maximum, 4);
  await review.getByText("Private", { exact: true }).waitFor();
  await review.getByText("7 days", { exact: true }).waitFor();
  await close();
  console.log(
    "Reviewed Postgres with retained custom capacity and private access",
  );

  await selectDestination("Applications");
  await page
    .getByRole("button", { name: "Application setup", exact: true })
    .click();
  await start("Create environment");
  await expectCollapsedResources({
    Compute: /^Scale to zero$/i,
    Database: /^New · scale to zero$/i,
    Cache: /^New · scale to zero$/i,
    Email: /^Disabled$/i,
  });
  const approval = review.getByRole("switch", {
    name: "Approve shared dependencies",
  });
  assert.equal(await approval.isVisible(), false);
  await customize.click();
  await choose(page, "WebSockets", "Shared");
  await customize.click();
  await approval.waitFor();
  assert.equal(await approval.getAttribute("aria-checked"), "false");
  assert.equal(await reviewChange.isDisabled(), true);
  await expectCollapsedResources({ WebSockets: /^Shared$/i });
  await approval.click();
  assert.equal(await reviewChange.isEnabled(), true);
  await customize.click();
  await choose(page, "Cache", "Shared with prefix");
  await customize.click();
  assert.equal(await approval.getAttribute("aria-checked"), "false");
  assert.equal(await reviewChange.isDisabled(), true);
  await approval.click();
  const environment = await requestReview("new-stage");
  assert.equal(environment.cache, "Shared with prefix");
  assert.equal(environment.sockets, "Shared");
  assert.equal(environment.database, "New · scale to zero");
  assert.equal(environment.storage, "None");
  assert.equal(environment.email, "Disabled");
  assert.equal(environment.reuse, true);
  await review.getByText(/Shared with Development.*sockets/i).waitFor();
  await close();
  console.log("Reviewed a shared environment after explicit approval");

  await selectDestination("Deployments");
  await start("Add preview automation");
  await expectCollapsedResources({
    Compute: /^Scale to zero$/i,
    Database: /^New · scale to zero$/i,
    Cache: /^New$/i,
    Email: /^Disabled$/i,
  });
  assert.equal(
    await review
      .getByRole("switch", { name: "Delete on close", exact: true })
      .getAttribute("aria-checked"),
    "true",
  );
  assert.equal(
    await review
      .getByRole("combobox", { name: "Linked secret reference" })
      .isVisible(),
    false,
  );
  assert.equal(
    await review
      .getByRole("switch", { name: "Enable wildcard HTTPS" })
      .isVisible(),
    false,
  );
  const preview = await requestReview("create-preview-rule");
  assert.equal(preview.secret, "none");
  assert.equal(preview.wildcard, false);
  assert.equal(preview.autoDelete, true);
  assert.equal(preview.email, "disabled");
  await close();
  assert.deepEqual(applies, []);
  assert.deepEqual(errors, []);
  console.log(
    "Reviewed a preview rule with isolation and teardown defaults intact and applied no changes",
  );
});
