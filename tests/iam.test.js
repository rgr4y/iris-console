import test from "node:test";
import assert from "node:assert/strict";
import { probe, endpoint } from "../server/iam.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
const permissions = [
  "run.services.get",
  "run.services.update",
  "run.revisions.list",
];
test("Only sends the allowlisted Google IAM request", async () => {
  assert.throws(() => probe(""));
  const call = probe("test-only", async (url, options) => {
    assert.equal(
      url,
      "https://run.googleapis.com/v2/projects/notarydash/locations/us-west1/services/notarydash-web:testIamPermissions",
    );
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer test-only");
    assert.deepEqual(JSON.parse(options.body), { permissions });
    return Response.json({});
  });
  assert.deepEqual(await call({ permissions }), { permissions: [] });
  await assert.rejects(call({ permissions: ["*"] }), { code: 400 });
  await assert.rejects(call({ permissions, resource: "elsewhere" }), {
    code: 400,
  });
});
test("Errors fail closed without leaking provider errors", async () => {
  for (const status of [401, 403, 429, 500]) {
    const check = probe(
      "test-only",
      async () => new Response("sensitive", { status }),
    );
    await assert.rejects(
      check({ permissions }),
      (err) =>
        !err.message.includes("sensitive") &&
        err.code === ([401, 403].includes(status) ? status : 502),
    );
  }
  await assert.rejects(
    probe("test-only", async () =>
      Response.json({ permissions: ["unexpected"] }),
    )({ permissions }),
    { code: 502 },
  );
});
test("Isolated Google-mode browser test using only a local fetch double", async (t) => {
  const script = `globalThis.fetch=async(url,opts)=>{
 if(url!==${JSON.stringify(endpoint)}||opts.headers.Authorization!=='Bearer fake-only')throw Error()
 return Response.json({permissions:['run.services.get']})
 }`;
  const server = spawn(
    process.execPath,
    [
      "--import",
      "data:text/javascript," + encodeURIComponent(script),
      "server/index.js",
      "--iam-live",
    ],
    {
      env: { ...process.env, PORT: "4787" },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  t.after(() => server.kill());
  const ready = once(server.stdout, "data");
  server.stdin.end("fake-only\n");
  await ready;
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto("http://127.0.0.1:4787/#settings");
  await page.getByText("Check Google IAM", { exact: true }).click();
  await page.getByText("Granted", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("Not returned", { exact: true }).count(),
    2,
  );
  assert(!(await page.content()).includes("fake-only"));
});
