import assert from "node:assert/strict";
import test from "node:test";
import { monitorPage, startBrowser, startFixture } from "./helpers/fixture.js";

test("saved deployment changes remain reviewable across sandbox destinations", async (t) => {
  const origin = await startFixture(t, 49256);
  const browser = await startBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = monitorPage(page);
  const bar = page.getByRole("region", { name: "Staged deployment" });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const select = async (name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page
      .getByRole("option", { name: option, exact: typeof option === "string" })
      .click();
  };
  const cancel = async () => {
    await button("Cancel").click();
    await page
      .locator('[role="dialog"]:not(.sandbox-window)')
      .waitFor({ state: "hidden" });
  };
  const closeResult = async () => {
    const result = page.getByRole("dialog", { name: "Result" });
    await result.waitFor();
    await page.keyboard.press("Escape");
    await result.waitFor({ state: "hidden" });
  };
  const confirm = async () => {
    await button("Review change").click();
    await button("Confirm").click();
    await closeResult();
  };

  await page.goto(origin);
  await page
    .getByRole("link", { name: "Open sandbox", exact: true })
    .or(button("Open sandbox"))
    .click();
  await select("Simulation role", "Admin");
  await select("Environment", /NotaryDash.*Development/);
  await select("Sandbox destination", /Delivery · Deployments$/);

  await button("More actions").click();
  await page
    .getByRole("menuitem", { name: "Configure build", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Application root" })
    .fill("apps/web");
  assert.equal(await bar.count(), 0);
  await confirm();

  await select("Sandbox destination", /Runtime · Compute$/);
  await bar
    .getByRole("status")
    .getByText(/1 change to deploy.*Development/)
    .waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.ok(
    await bar.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight
      );
    }),
    "The staged controls fit in the mobile viewport before scrolling",
  );
  await button("Change role or environment").click();
  await select("Environment", /NotaryDash.*Production/);
  await page
    .getByRole("heading", { name: "NotaryDash / Production" })
    .waitFor();
  assert.equal(await bar.count(), 0);
  await button("Change role or environment").click();
  await select("Environment", /NotaryDash.*Development/);
  await select("Sandbox destination", /Runtime · Compute$/);
  await bar.getByRole("button", { name: "Review", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review change" });
  await review
    .getByText(/apps\/web/)
    .first()
    .waitFor();
  assert.equal(
    await review.getByRole("button", { name: "Confirm" }).count(),
    0,
  );
  await review.getByRole("button", { name: "Close review" }).click();
  await review.waitFor({ state: "hidden" });

  const deploy = bar.getByRole("button", { name: "Deploy staged changes" });
  await deploy.click();
  await cancel();
  await bar.waitFor();

  await deploy.click();
  await select("Simulated outcome", "build-failure");
  await confirm();
  await bar
    .getByRole("status")
    .getByText(/1 change to deploy/)
    .waitFor();

  await deploy.click();
  await confirm();
  await bar.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});
