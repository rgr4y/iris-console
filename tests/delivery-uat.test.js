import assert from "node:assert/strict";
import test from "node:test";
import { choose, monitorPage, startBrowser, startFixture } from "./helpers/fixture.js";

test("browser UAT for saved redeploy groups and captured runtime and secret changes", async (t) => {
  const origin = await startFixture(t, 49257);
  const page = await (await startBrowser(t)).newPage({
    viewport: { width: 390, height: 844 },
  });
  const errors = monitorPage(page);
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function destination(title) {
    await choose(page, "Sandbox destination", new RegExp(" · " + title + "$"));
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
  }
  async function action(name) {
    const open = button(name);
    const more = button("More actions");
    await open.or(more).first().waitFor();
    if (await open.isVisible()) await open.click();
    else {
      await more.click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    }
  }
  const review = page.getByRole("dialog", { name: "Review change" });
  const result = page.getByRole("dialog", { name: "Result" });
  async function preview() {
    await review.getByRole("button", { name: "Review change", exact: true }).click();
    await review.getByRole("button", { name: "Confirm", exact: true }).waitFor();
  }
  async function apply(title) {
    await review.getByRole("button", { name: "Confirm", exact: true }).click();
    await result.getByRole("heading", { name: title }).waitFor();
    await page.keyboard.press("Escape");
    await result.waitFor({ state: "hidden" });
  }
  await page.goto(origin);
  await page.getByRole("link", { name: "Open sandbox", exact: true }).click();
  await choose(page, "Simulation role", "Admin");
  await choose(page, "Environment", /NotaryDash.*Development/);

  await destination("Redeploy groups");
  await action("Choose redeploy targets");
  await review.getByRole("switch", { name: "notarydash-web", exact: true }).click();
  await review.getByRole("switch", { name: "notarydash-www", exact: true }).click();
  await preview();
  await apply("Redeploy group saved");

  await destination("Shared secrets");
  await action("New reference");
  await preview();
  await apply("Reference created");
  await action("Link environment");
  await preview();
  await apply("Reference staged");

  await destination("Web service");
  await action("Configure runtime and references");
  await choose(page, "PHP version", "8.3");
  await preview();
  await apply("Configuration staged");

  await destination("Deployments");
  await action("Deploy");
  await choose(page, "Simulated outcome", "queued");
  await preview();
  await review.getByText('"APP_SIGNING_KEY"', { exact: true }).waitFor();
  await apply("Deployment Queued");

  await destination("Shared secrets");
  await action("Rotate reference");
  await preview();
  await apply("Reference rotated");

  await destination("Web service");
  await action("Configure runtime and references");
  await choose(page, "PHP version", "8.5");
  await preview();
  await apply("Configuration staged");

  await destination("Deployments");
  await action("Reconcile deployment");
  await preview();
  await apply("Deployment confirmed");

  await destination("Web service");
  await page.getByText("Runtime image: PHP 8.3", { exact: true }).first().waitFor();

  await destination("Shared secrets");
  const current = page.getByRole("heading", { name: "Current environment", exact: true }).locator("..");
  await current.getByText("v1", { exact: true }).waitFor();
  await current.getByText("v2", { exact: true }).waitFor();

  await destination("Redeploy groups");
  await action("Simulate service configuration change");
  await review.getByRole("spinbutton", { name: "Request timeout (seconds)" }).fill("420");
  await preview();
  await apply("Service configuration updated");
  await action("Redeploy saved group");
  await choose(page, "Simulated health check", "unhealthy");
  await preview();
  await review.getByText("Saved staged changes", { exact: true }).waitFor();
  await apply("Redeploy group failed health checks");
  await action("Redeploy saved group");
  await preview();
  await apply("Redeploy group verified");
  await page.getByRole("region", { name: "Staged deployment" }).getByRole("status")
    .getByText(/2 changes to deploy/).waitFor();
  await destination("Web service");
  const capacity = page.getByRole("heading", { name: "Serving capacity", exact: true }).locator("..");
  await capacity.getByText("420s", { exact: true }).waitFor();
  await page.getByText("Runtime image: PHP 8.3", { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});
