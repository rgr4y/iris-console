import test from "node:test";
import assert from "node:assert/strict";
import { probe, endpoint } from "../server/iam.js";
import { startFixture, startBrowser, monitorPage } from "./helpers/fixture.js";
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
  const base = await startFixture(t, 4787, {
    preload: script,
    liveToken: "fake-only",
  });
  const browser = await startBrowser(t);
  const page = await browser.newPage();
  const errors = monitorPage(page);
  await page.goto(base + "/#settings");
  await page.getByText("Check Google IAM", { exact: true }).click();
  await page.getByText("Granted", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("Not returned", { exact: true }).count(),
    2,
  );
  assert(!(await page.content()).includes("fake-only"));
  assert.deepEqual(errors, []);
});
