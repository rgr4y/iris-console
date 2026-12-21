import assert from "node:assert/strict";
import test from "node:test";
import {
  startFixture,
  startBrowser,
  choose,
  monitorPage,
  verifyFormattedJson,
} from "../tests/helpers/fixture.js";
// This test is intentionally separate from the short PR smoke test. It uses the built app.
test("visit each sandbox destination and check the first JSON response", async (t) => {
  const base = await startFixture(t, 49191);
  const engine = process.env.IRIS_BROWSER || "chromium";
  assert.ok(["chromium", "firefox", "webkit"].includes(engine));
  const browser = await startBrowser(t, engine);
  const desktop = process.env.IRIS_DESKTOP === "1";
  const viewport = desktop
    ? { width: 1440, height: 960 }
    : { width: 390, height: 844 };
  console.log(engine, viewport.width + "px");
  const pages = [
    ["Admin", false],
    ["Finance", true],
    ["Viewer", true],
    ["Operator", false],
  ];
  const seen = new Set();
  const detailChecks = new Set();
  for (const [role, dark] of pages) {
    const p = await browser.newPage({
      viewport,
      reducedMotion: "reduce",
      colorScheme: dark ? "dark" : "light",
    });
    p.setDefaultTimeout(5000);
    const errors = monitorPage(p);
    await p.goto(base);
    if (dark)
      await p.getByRole("button", { name: "Toggle color mode" }).click();
    await p.getByRole("link", { name: "Open sandbox", exact: true }).click();
    await choose(p, "Simulation role", role);
    await p.getByRole("combobox", { name: "Environment", exact: true }).click();
    const pending = p.waitForResponse(
      (r) => r.url().includes("/api/lab?") && r.url().includes("scope=nd-dev"),
    );
    await p.getByRole("option", { name: /NotaryDash.*Development/ }).click();
    const snapshot = await (await pending).json();
    assert.ok(snapshot.views?.length);
    const picker = p.getByRole("combobox", {
      name: "Sandbox destination",
      exact: true,
    });
    if (!desktop) await picker.waitFor();
    let count = 0;
    for (const v of snapshot.views) {
      if (desktop) {
        await p.keyboard.press(
          process.platform === "darwin" ? "Meta+k" : "Control+k",
        );
        const dialog = p.getByRole("dialog");
        await dialog.locator("input").fill(v.title);
        await dialog.getByRole("option").first().waitFor();
        await dialog.locator("input").press("Enter");
        await dialog.waitFor({ state: "hidden" });
      } else {
        await picker.click();
        await p
          .getByRole("option", { name: v.group + " · " + v.title, exact: true })
          .click();
      }
      await p.getByRole("heading", { name: v.title }).first().waitFor();
      await p.getByRole("listbox").waitFor({ state: "hidden" });
      const width = await p.evaluate(
        () => document.documentElement.scrollWidth,
      );
      if (width > viewport.width) console.error(role, v.id, "overflow", width);
      assert.equal(
        width,
        viewport.width,
        role + " " + v.id + " horizontal overflow",
      );
      const details = p.getByRole("button", { name: "Details", exact: true });
      if (await details.count()) {
        await details.first().click();
        const dialog = p.getByRole("dialog", { name: "Details" });
        await dialog.waitFor();
        const terms = dialog.locator("dl dt");
        const values = dialog.locator("dl dd");
        assert.ok((await terms.count()) > 0, v.id + " has a readable summary");
        assert.equal(await terms.count(), await values.count());
        for (let i = 0; i < await terms.count(); i++) {
          assert.ok(await terms.nth(i).isVisible(), v.id + " summary term is visible");
          assert.ok(await values.nth(i).isVisible(), v.id + " summary value is visible");
          assert.ok((await terms.nth(i).innerText()).trim());
          assert.ok((await values.nth(i).innerText()).trim());
        }
        assert.equal(await dialog.locator("pre").count(), 0);
        await dialog.getByRole("button", { name: "Resource JSON" }).click();
        await verifyFormattedJson(dialog);
        detailChecks.add(v.id);
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      assert.deepEqual(errors, []);
      seen.add(v.id);
      count++;
      console.log(
        role,
        v.id,
        (await details.count()) ? "JSON checked" : "visible",
      );
    }
    console.log(role, count, "views visited");
    await p.close();
  }
  assert.ok(seen.size >= 57);
  assert.ok(detailChecks.size > 0);
  console.log(
    "Distinct destinations checked",
    seen.size,
    "with JSON",
    detailChecks.size,
  );
});
