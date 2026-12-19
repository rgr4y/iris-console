import test from "node:test";
import { startFixture, startBrowser, monitorPage } from "./helpers/fixture.js";
import assert from "node:assert/strict";
import { join } from "node:path";

test("scoped Compute filters and workload group lifecycle", async (t) => {
  const origin = await startFixture(t, 49219);
  const page = await (
    await startBrowser(t)
  ).newPage({ viewport: { width: 390, height: 844 } });
  const errors = monitorPage(page);
  const screenshots = process.env.IRIS_COMPUTE_SCREENSHOTS;
  async function capture(filename) {
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, filename),
        fullPage: true,
        animations: "disabled",
      });
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  const select = async (name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page
      .getByRole("option", { name: option, exact: typeof option === "string" })
      .click();
  };
  await page.goto(origin);
  await page
    .getByRole("link", { name: "Open sandbox", exact: true })
    .or(button("Open sandbox"))
    .click();
  await select("Simulation role", "Admin");
  await select("Environment", /NotaryDash.*Development/);
  await select("Sandbox destination", /Runtime · Compute$/);
  await capture("10-Compute.png");
  await select("Workload type", "Worker pool");
  await page.getByText("notarydash-queue", { exact: true }).waitFor();
  await button("Environment compute settings").click();
  await button("Choose workloads").click();
  await page.getByRole("switch").nth(0).click();
  await page.getByRole("switch").nth(1).click();
  async function confirm(expected, screenshot) {
    await button("Review change").click();
    if (expected) {
      const review = page.getByRole("dialog");
      await review
        .getByText(/notarydash-web/)
        .first()
        .waitFor();
      await review
        .getByText(/notarydash-queue/)
        .first()
        .waitFor();
      await review
        .getByText(/NotaryDash.*Development/)
        .first()
        .waitFor();
    }
    await button("Confirm").click();
    const result = page.getByRole("dialog", { name: "Result" });
    await result.waitFor();
    if (expected) await result.getByText(expected).first().waitFor();
    if (screenshot) await capture(screenshot);
    await page.keyboard.press("Escape");
    await result.waitFor({ state: "hidden" });
  }
  await confirm();
  await capture("11-Workload-groups.png");
  await button("Compute").click();
  await button("Stop selected workloads").click();
  await select("Simulated failure", /notarydash-queue/);
  await confirm(/partially completed/i, "12-Partial-stop-result.png");
  await select("State", "Stopped");
  await page.getByText("notarydash-web", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("notarydash-queue", { exact: true }).count(),
    0,
  );
  await button("Start selected workloads").click();
  await confirm(/complete/i);
  await select("State", "Running");
  await page.getByText("notarydash-web", { exact: true }).waitFor();
  await page.getByText("notarydash-queue", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
