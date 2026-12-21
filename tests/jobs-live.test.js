import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveJobs } from "../server/jobs-live.js";
test("confirmation binds session, rechecks permission, persists outcome, and submits once", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "iris-job-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let current = true,
    afterAuthorize = () => {},
    calls = 0,
    allow = true,
    fail = false;
  const file = join(dir, "audit.db"),
    provider = {
      authorize: async (_, job) => {
        if (job === "notarydash-artisan-up")
          throw Object.assign(Error("Denied"), { code: 403 });
        afterAuthorize();
        return allow;
      },
      start: async () => {
        calls++;
        if (fail) throw Error();
        return "operation";
      },
      latest: async (job) =>
        job === "notarydash-migrate"
          ? { execution: "fixture-latest", state: "failed" }
          : null,
      status: async () => ({
        state: "succeeded",
        execution: "fixture-execution",
      }),
    };
  let svc = createLiveJobs(file, provider);
  t.after(() => svc.close());
  const session = (email) => ({
    expires: Date.now() + 60000,
    db: { users: [{ id: "google", email }] },
  });
  const signed = session("first@example.invalid"),
    other = session("second@example.invalid");
  const call = (route, body, s = signed) =>
    svc.handle({
      path: "/api/live-jobs" + route,
      method: body ? "POST" : "GET",
      body,
      signed: s,
      isCurrentSession: () => current,
    });
  const first = await call("");
  assert.deepEqual(
    first.jobs.map((x) => x.allowed),
    [true, false, true],
  );
  // Denied jobs never reach Cloud Run for their last execution.
  assert.deepEqual(
    first.jobs.map((x) => x.latest?.state ?? x.latest),
    ["failed", null, null],
  );
  assert.equal(typeof first.checkedAt, "number");
  const { token } = await call("/review", { job: "notarydash-migrate" });
  await assert.rejects(call("/execute", { token }, other), { code: 409 });
  allow = false;
  await assert.rejects(call("/execute", { token }), { code: 403 });
  allow = true;
  afterAuthorize = () => {
    current = false;
  };
  await assert.rejects(call("/execute", { token }), { code: 401 });
  assert.equal(calls, 0);
  current = true;
  afterAuthorize = () => {};
  assert.deepEqual((await call("")).history, []);
  const [a, b] = await Promise.all([
    call("/execute", { token }),
    call("/execute", { token }),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(a.hasOperation, true);
  assert.equal(calls, 1);
  assert.equal(a.actor, "first@example.invalid");
  await assert.rejects(call("/status", { id: "missing" }), { code: 404 });
  assert.equal((await call("/status", { id: a.id })).state, "succeeded");
  fail = true;
  const second = await call("/review", { job: "notarydash-artisan-down" });
  assert.equal(
    (await call("/execute", { token: second.token })).state,
    "unknown",
  );
  await call("/execute", { token: second.token });
  assert.equal(calls, 2);
  svc.close();
  svc = createLiveJobs(file, provider);
  assert.deepEqual((await call("")).history.map((r) => r.hasOperation).sort(), [
    false,
    true,
  ]);
  // Operators with the job grant share one audit trail, with the actor on every row.
  assert.deepEqual(
    (await call("", undefined, other)).history.map((r) => r.actor),
    ["first@example.invalid", "first@example.invalid"],
  );
  await assert.rejects(call("/review", { job: "unknown" }), { code: 400 });
});
