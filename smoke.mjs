import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto(new URL("./dist/index.html", import.meta.url).href);
    await page.locator(".stats").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: "docs/console-" + width + ".png",
      fullPage: true,
    });
    await page.locator(".stats button").nth(1).click();
    await page.locator("svg[role=slider]").press("ArrowLeft");
    assert.equal(
      await page.locator("[role=slider]").getAttribute("aria-valuenow"),
      "29",
    );
    await page.locator("main select").selectOption("6");
    await page.locator("[role=slider]").press("Home");
    assert.match(
      await page.locator("[role=slider]").getAttribute("aria-valuetext"),
      /08:00/,
    );
    await page.getByText("Review release").click();
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "hidden" });
    assert.match(
      await page.evaluate(() => document.activeElement.textContent),
      /Review release/,
    );
    await page.locator("header select").selectOption("Staging");
    for (const route of [
      "releases",
      "services",
      "logs",
      "storage",
      "settings",
      "overview",
    ]) {
      console.log(width, route);
      await page.locator('[href="#' + route + '"]').click();
      await page
        .locator('[aria-current=page][href="#' + route + '"]')
        .waitFor();
      assert(
        await page.evaluate(() => document.body.scrollWidth <= innerWidth),
      );
      if (route === "releases") {
        await page.getByText("Compare revisions").click();
        await page.locator("#comparison-revision").waitFor();
        await page.getByText("Back to history").click();
        await page.locator(".release-button").nth(1).click();
        await page.getByText("Review rollback").click();
        assert.match(await page.locator(".review").innerText(), /Staging/);
        await page.getByText("Simulate rollback").click();
        await page.locator(".result").waitFor();
        await page.keyboard.press("Escape");
      } else if (route !== "overview") {
        await page.locator(".operation-toggle").first().click();
        await page.locator(".operation-detail").waitFor();
        if (route === "services") {
          const minimum = page.locator("input[type=number]").first();
          await minimum.fill("101");
          assert(await page.getByText("Preview scaling").isDisabled());
          await minimum.fill("1");
          await page.getByText("Preview scaling").click();
          await page.locator("main [role=status]").waitFor();
        }
        if (route === "logs") {
          await page.locator("main select").selectOption("INFO");
          await page.locator("input").fill("no-such-event");
          assert.equal(await page.locator("tbody").count(), 0);
          await page.locator("main button").first().click();
          await page.locator("tbody").waitFor();
        }
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
