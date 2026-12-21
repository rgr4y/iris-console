import test from "node:test";
import assert from "node:assert/strict";
import {
  choose,
  startFixture,
  startBrowser,
  navigate,
  monitorPage,
} from "./helpers/fixture.js";

// Measure real samples from Chromium's Web Audio renderer. No microphone or audio file.
function observeOutput() {
  const RealAudio = window.AudioContext;
  window.audioTest = {
    contexts: 0,
    closed: 0,
    notes: [],
    peak: 0,
    ended: 0,
    animations: [],
  };
  document.addEventListener("animationstart", (e) =>
    window.audioTest.animations.push(e.animationName),
  );
  window.AudioContext = class extends RealAudio {
    constructor() {
      super();
      const stats = window.audioTest;
      stats.contexts++;
      const original = AudioNode.prototype.connect;
      const meter = this.createAnalyser();
      meter.fftSize = 2048;
      original.call(meter, this.destination);
      const data = new Float32Array(meter.fftSize);
      const poll = window.setInterval(() => {
        if (this.state === "closed") {
          clearInterval(poll);
          return;
        }
        meter.getFloatTimeDomainData(data);
        for (const sample of data)
          stats.peak = Math.max(stats.peak, Math.abs(sample));
      }, 12);
      this.createGain = () => {
        const gain = RealAudio.prototype.createGain.call(this);
        gain.connect = (target, ...args) =>
          original.call(
            gain,
            target === this.destination ? meter : target,
            ...args,
          );
        return gain;
      };
    }
    createOscillator() {
      const oscillator = super.createOscillator();
      const start = oscillator.start.bind(oscillator);
      const tune = oscillator.frequency.setValueAtTime.bind(
        oscillator.frequency,
      );
      let frequency;
      oscillator.frequency.setValueAtTime = (value, time) => {
        frequency = value;
        return tune(value, time);
      };
      oscillator.start = (when) => {
        window.audioTest.notes.push({ frequency, when });
        start(when);
      };
      oscillator.addEventListener("ended", () => window.audioTest.ended++);
      return oscillator;
    }
    close() {
      window.audioTest.closed++;
      return super.close();
    }
  };
}
const stats = (page) => page.evaluate(() => window.audioTest);
const toggle = (page) =>
  page.getByRole("button", { name: "Interface sounds", exact: true });
const database = (page) => page.locator("[data-node=notarydash-prod]");
async function dismiss(page) {
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}

test("sound requires a gesture, renders audio, persists and mutes immediately", async (t) => {
  const origin = await startFixture(t, 4790);
  const browser = await startBrowser(t);
  const context = await browser.newContext();
  await context.addInitScript(observeOutput);
  const page = await context.newPage();
  const errors = monitorPage(page);
  await page.goto(origin);
  await database(page).click();
  await dismiss(page);
  assert.equal((await stats(page)).contexts, 0);
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
  await navigate(page, "settings");
  const preference = page.getByRole("switch", { name: /Interface sounds/ });
  const preview = page.getByRole("button", { name: "Play sample" });
  assert(await preview.isDisabled());
  await preference.click();
  await page.waitForFunction(() => window.audioTest.ended === 2);
  const previewStats = await stats(page);
  console.log("Measured peak amplitude", previewStats.peak.toFixed(4));
  assert(previewStats.peak > 0.005 && previewStats.peak < 0.09);
  assert.equal(previewStats.contexts, 1);
  assert.deepEqual(
    previewStats.notes.map((note) => note.frequency),
    [523.25, 783.99],
  );
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "true");
  await preview.click();
  await page.waitForFunction(() => window.audioTest.notes.length === 4);
  assert.equal((await stats(page)).contexts, 1);
  await page.reload();
  await preference.waitFor();
  assert.equal(await preference.getAttribute("aria-checked"), "true");
  assert.equal((await stats(page)).contexts, 0);
  await navigate(page, "overview");
  await database(page).hover();
  assert.equal((await stats(page)).contexts, 0);
  await database(page).click();
  await page.waitForFunction(() => window.audioTest.ended === 1);
  await dismiss(page);
  assert.deepEqual(
    (await stats(page)).notes.map((note) => note.frequency),
    [659.25],
  );
  await navigate(page, "access");
  await page.getByRole("checkbox", { name: /^Capacity/ }).click();
  await page.getByRole("button", { name: "Review changes" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Save changes" })
    .click();
  await page
    .getByText(/Simulation saved · alex/)
    .first()
    .waitFor();
  await page.waitForFunction(() => window.audioTest.ended === 3);
  assert.deepEqual(
    (await stats(page)).notes.map((note) => note.frequency),
    [659.25, 523.25, 783.99],
  );
  await page.route("**/api/access/alex", (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: { code: 409, message: "Refresh and review the latest version." },
      },
    }),
  );
  await page.getByRole("checkbox", { name: /^Capacity/ }).click();
  const review = page.getByRole("button", { name: "Review changes" });
  await review.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Loses access").waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await stats(page)).notes.length, 3);
  await review.click();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("Refresh and review the latest version.").waitFor();
  await page.waitForFunction(() => window.audioTest.ended === 5);
  assert.deepEqual(
    (await stats(page)).notes.slice(-2).map((note) => note.frequency),
    [392, 329.63],
  );
  await navigate(page, "settings");
  await preview.click();
  await toggle(page).click();
  assert.equal(await preference.getAttribute("aria-checked"), "false");
  assert.equal((await stats(page)).closed, 1);
  const notes = (await stats(page)).notes.length;
  await navigate(page, "overview");
  await database(page).click();
  await dismiss(page);
  assert.equal((await stats(page)).notes.length, notes);
  await page.reload();
  await database(page).waitFor();
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
  assert.equal((await stats(page)).contexts, 0);
  assert.deepEqual(
    errors.filter((message) => !message.includes("409")),
    [],
  );
});
test("the console stays usable when local sound storage or playback is blocked", async (t) => {
  const origin = await startFixture(t, 4791);
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  const errors = monitorPage(page);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "iris:interface-sounds")
        throw new DOMException("Blocked", "SecurityError");
      return original.call(this, key, value);
    };
    window.AudioContext = class {
      constructor() {
        throw new Error("Audio unavailable");
      }
    };
  });
  await page.goto(origin + "/#settings");
  await toggle(page).click();
  await page.getByText(/Sound is unavailable/).waitFor();
  await page.getByText(/This preference lasts until reload/).waitFor();
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
  await navigate(page, "overview");
  await database(page).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Resource JSON", exact: true })
    .waitFor();
  assert.deepEqual(errors, []);
});
test("motion follows system changes and keyboard focus activates the same connections", async (t) => {
  const origin = await startFixture(t, 4793);
  const browser = await startBrowser(t);
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  const errors = monitorPage(page);
  await page.addInitScript(observeOutput);
  await page.goto(origin);
  await database(page).waitFor();
  await page.waitForFunction(() =>
    window.audioTest.animations.some((name) => name.startsWith("iris-block")),
  );
  assert((await stats(page)).animations.includes("iris-view"));
  await database(page).focus();
  await page.locator("path.lit").first().waitFor({ state: "attached" });
  assert.equal(await page.locator("path.lit").count(), 3);
  await page.waitForFunction(() =>
    window.audioTest.animations.some((name) => name.startsWith("iris-connect")),
  );
  await page.keyboard.press("Enter");
  await dismiss(page);
  assert(await database(page).evaluate((el) => el === document.activeElement));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await navigate(page, "settings");
  await page.getByText(/Reduced motion/).waitFor();
  await page.evaluate(() => (window.audioTest.animations = []));
  await navigate(page, "overview");
  await database(page).focus();
  await page.locator("path.lit").first().waitFor({ state: "attached" });
  assert.equal(
    await database(page).evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  assert.equal(
    await page
      .locator("path.lit")
      .first()
      .evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  await page.keyboard.press("Enter");
  await dismiss(page);
  assert.deepEqual(
    (await stats(page)).animations.filter((name) => name.startsWith("iris-")),
    [],
  );
  assert.deepEqual(errors, []);
});

test("muting a second tab stops the first tab without autoplaying either one", async (t) => {
  const origin = await startFixture(t, 4798);
  const browser = await startBrowser(t);
  const context = await browser.newContext();
  await context.addInitScript(observeOutput);
  const page = await context.newPage();
  const other = await context.newPage();
  const errors = [monitorPage(page), monitorPage(other)];
  await Promise.all([page.goto(origin), other.goto(origin + "/#settings")]);
  const preference = other.getByRole("switch", { name: /Interface sounds/ });
  await preference.waitFor();
  await toggle(page).click();
  await other
    .getByRole("switch", { name: /Interface sounds/, checked: true })
    .waitFor();
  assert.equal((await stats(other)).contexts, 0);
  await preference.click();
  await page.waitForFunction(() => window.audioTest.closed === 1);
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
  assert.equal((await stats(other)).contexts, 0);
  assert.deepEqual(errors, [[], []]);
});

test("explicit motion overrides persist and can be returned to the system", async (t) => {
  const origin = await startFixture(t, 4801);
  const browser = await startBrowser(t);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const errors = monitorPage(page);
  await page.goto(origin + "/#settings");
  await choose(page, "Motion", "Standard");
  await page.reload();
  await page.getByText(/Standard motion.*Override/).waitFor();
  await navigate(page, "overview");
  await database(page).waitFor();
  assert.match(
    await database(page).evaluate((el) => getComputedStyle(el).animationName),
    /iris-block/,
  );
  await navigate(page, "settings");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await choose(page, "Motion", "Reduced");
  await page.getByText(/Reduced motion.*Override/).waitFor();
  await navigate(page, "overview");
  await database(page).waitFor();
  assert.equal(
    await database(page).evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  await navigate(page, "settings");
  await choose(page, "Motion", "Follow system");
  await page.getByText(/Standard motion.*System/).waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByText(/Reduced motion.*System/).waitFor();
  assert.deepEqual(errors, []);
});
