import { test } from "node:test";
import assert from "node:assert/strict";
import { sample } from "../../server/lab/sample.js";
import { computeModel } from "./compute-model.js";

test("group actions affect only selected eligible workloads in one environment", () => {
  const runtime = () => ({ workers: [{ id: "batch", min: 0 }] });
  const ctx = sample(),
    state = runtime(),
    other = runtime();
  const model = () => computeModel(ctx, state);
  assert.equal(
    model().workloads.find((w) => w.id === "worker-batch").state,
    "Idle",
  );
  assert.throws(() => model().save(["vm-utility"]));
  model().save(["web"]);
  model().apply("stop");
  assert.equal(model().workloads[0].state, "Stopped");
  assert.equal(model().workloads[1].state, "Idle");
  assert.deepEqual(computeModel(ctx, other).selected, []);
  model().apply("start");
  assert.equal(model().workloads[0].state, "Running");
  assert.throws(() =>
    computeModel({ ...ctx, role: "viewer" }, state).apply("stop"),
  );
});
