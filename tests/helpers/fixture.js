import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium, webkit, firefox } from "playwright";

const entry = fileURLToPath(new URL("../../server/index.js", import.meta.url));

export async function startFixture(t, port, { preload, liveToken } = {}) {
  const origin = "http://127.0.0.1:" + port;
  const args = preload
    ? ["--import", "data:text/javascript," + encodeURIComponent(preload)]
    : [];
  const server = spawn(
    process.execPath,
    [...args, entry, liveToken ? "--iam-live" : "--ephemeral"],
    {
      cwd: "/",
      env: { ...process.env, PORT: String(port) },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "exit", {
        signal: AbortSignal.timeout(3000),
      });
      server.kill();
      await closed;
    }
  });
  const controller = new AbortController();
  const started = new Promise((resolve, reject) => {
    const failed = (code) =>
      reject(
        Error("Fixture server terminated during startup (exit " + code + ")"),
      );
    server.once("error", reject);
    server.once("exit", failed);
    server.stdout.on("data", (chunk) => {
      if (String(chunk).includes("Iris fixture server " + origin)) {
        server.off("exit", failed);
        resolve();
      }
    });
    controller.signal.addEventListener("abort", () =>
      reject(Error("Fixture startup timed out")),
    );
  });
  server.stdin.end(liveToken ? liveToken + "\n" : "");
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    await started;
  } finally {
    clearTimeout(timeout);
  }
  return origin;
}

export async function startBrowser(t, name = "chromium") {
  const engine = { chromium, webkit, firefox }[name];
  if (!engine) throw Error("Unknown test browser " + name);
  const executablePath =
    name === "chromium"
      ? process.env.CHROMIUM
      : name === "firefox"
        ? process.env.IRIS_FIREFOX
        : undefined;
  const browser = await engine.launch({ executablePath });
  t.after(() => browser.close());
  return browser;
}
export function monitorPage(page) {
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 200));
  });
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith("http") && url.hostname !== "127.0.0.1")
      errors.push("Unexpected host " + url.hostname);
  });
  return errors;
}
export async function choose(page, label, name) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}
export async function navigate(page, route) {
  const nav = page.getByRole("navigation", { name: "Workspace" });
  const trigger = nav.getByRole("button", { name: "Workspace navigation" });
  if (await page.evaluate(() => matchMedia("(max-width: 1023px)").matches)) {
    await trigger.waitFor();
    await trigger.click();
    await page.locator('[role="menu"] [href="#' + route + '"]').click();
    await page.waitForURL("**/#" + route);
  } else {
    await nav.locator('[href="#' + route + '"]').click();
    await nav.locator('[aria-current="page"][href="#' + route + '"]').waitFor();
  }
}

export async function revealResourceJson(dialog) {
  const disclosure = dialog.getByRole("button", {
    name: "Resource JSON",
    exact: true,
  });
  await disclosure.waitFor();
  assert.equal(
    await dialog.getByLabel("Formatted JSON response").isVisible(),
    false,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "Copy JSON", exact: true })
      .count(),
    0,
  );
  await disclosure.click();
  return verifyFormattedJson(dialog);
}

export async function verifyFormattedJson(container, index = 0) {
  const formatted = container
    .locator('pre[aria-label="Formatted JSON response"]')
    .nth(index);
  await formatted.waitFor();
  const source = await formatted.textContent();
  assert.equal(source, JSON.stringify(JSON.parse(source), null, 2));
  assert.match(source, /\n  "/);
  const styles = await formatted.evaluate(async (pre) => {
    await document.fonts.ready;
    const code = pre.querySelector("code");
    const key = code.querySelector(".hljs-attr");
    const tokens = [...code.querySelectorAll("span")];
    const semantic = [...code.querySelectorAll("span[class]")];
    return {
      loaded: document.fonts.check('12px "JetBrains Mono"'),
      highlighted: semantic.length,
      badTokens: tokens.flatMap((token) => {
        const { fontFamily, fontSize } = getComputedStyle(token);
        return /JetBrains Mono/.test(fontFamily) && fontSize === "12px"
          ? []
          : [{ text: token.textContent.slice(0, 32), fontFamily, fontSize }];
      }),
      keyColor: key && getComputedStyle(key).color,
      valueColors: code.querySelectorAll(
        ".hljs-string, .hljs-number, .hljs-literal",
      ).length
        ? [
            ...new Set(
              [
                ...code.querySelectorAll(
                  ".hljs-string, .hljs-number, .hljs-literal",
                ),
              ].map((token) => getComputedStyle(token).color),
            ),
          ]
        : [],
    };
  });
  assert.equal(styles.loaded, true);
  assert.ok(styles.highlighted > 1);
  assert.deepEqual(styles.badTokens, []);
  assert.ok(styles.keyColor && styles.valueColors.length);
  assert.ok(styles.valueColors.some((color) => color !== styles.keyColor));
  return JSON.parse(source);
}
