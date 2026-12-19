import assert from "node:assert/strict";
import test from "node:test";
import { createLab } from "../../server/lab/engine.js";

test("Compute commits only successful group targets and isolates group operations by environment", () => {
  const lab = createLab();
  const url = (path) => new URL(path, "http://localhost");
  const snapshot = (scope, role = "admin") =>
    lab("GET", url(`/api/lab?role=${role}&scope=${scope}`));
  const view = (scope, id) =>
    snapshot(scope).views.find((item) => item.id === id);
  const row = (scope, id) =>
    view(scope, "compute")
      .sections.flatMap((s) => s.rows)
      .find((r) => r.id === id);
  const state = (scope, id) => row(scope, id).status;
  const dev = "nd-dev";
  const prod = "nd-prod";
  const other = "ac-dev";
  const web = "web";
  const worker = "worker-background";
  const untouched = "notarydash-scheduler";
  const action = (id) => "compute-group-" + id;
  const review = (scope, id, values, role = "admin") => {
    const version = String(snapshot(scope, role).version);
    const draft = lab(
      "POST",
      url("/api/lab/review"),
      { role, scope, action: action(id), values },
      version,
    );
    return { draft, version };
  };
  const apply = (scope, { draft, version }) =>
    lab(
      "POST",
      url("/api/lab/apply"),
      { role: "admin", scope, id: draft.id },
      version,
    );
  const configure = (scope, ids) => {
    const page = view(scope, "compute-settings");
    const targets = page.sections.flatMap((s) => s.rows);
    const op = page.actions.find((a) => a.id === action("configure"));
    const values = Object.fromEntries(
      op.fields.map((f, i) => [f.key, ids.includes(targets[i].id)]),
    );
    apply(scope, review(scope, "configure", values));
  };
  const perform = (scope, verb, failure) => {
    const op = view(scope, "compute").actions.find(
      (a) => a.id === action(verb),
    );
    const fields = Object.fromEntries(
      op.fields.map((f) => [f.key, failure ?? f.value]),
    );
    const reviewed = review(scope, verb, fields);
    return { preview: reviewed.draft, result: apply(scope, reviewed) };
  };

  configure(dev, [web, worker]);
  configure(prod, [worker]);
  assert.throws(() => review(dev, "stop", {}, "viewer"), { code: 403 });
  assert.throws(() => review(dev, "stop", { failure: untouched }), {
    code: 400,
  });
  const stop = perform(dev, "stop", worker);
  assert.equal(stop.result.status, "partial");
  assert.match(stop.result.title, /partial/i);
  assert.match(JSON.stringify(stop.preview.changes), /notarydash-web/);
  assert.match(JSON.stringify(stop.preview.changes), /notarydash-queue/);
  assert.doesNotMatch(
    JSON.stringify(stop.preview.changes),
    /notarydash-scheduler/,
  );
  assert.match(JSON.stringify(stop.result), /fail/i);
  assert.equal(state(dev, web), "Stopped");
  assert.equal(state(dev, worker), "Running");
  assert.equal(state(dev, untouched), "Running");
  assert.equal(state(prod, web), "Running");
  assert.equal(state(prod, worker), "Running");
  assert.equal(state(other, web), "Running");

  assert.match(JSON.stringify(perform(dev, "stop").result), /already stopped/i);
  assert.equal(state(dev, worker), "Stopped");
  const start = perform(dev, "start", web);
  assert.equal(start.result.status, "partial");
  assert.match(start.result.title, /partial/i);
  assert.match(JSON.stringify(start.result), /fail/i);
  assert.equal(state(dev, web), "Stopped");
  assert.equal(state(dev, worker), "Running");
  assert.match(
    JSON.stringify(perform(dev, "start").result),
    /already running/i,
  );
  assert.equal(state(dev, web), "Running");
  assert.equal(state(prod, worker), "Running");

  const productionFailed = perform(prod, "stop", worker);
  assert.equal(productionFailed.result.status, "failed");
  assert.equal(state(prod, worker), "Running");
  assert.equal(state(dev, worker), "Running");
  assert.equal(
    snapshot(dev).events.filter((event) => event.result === "partial").length,
    2,
  );
  assert.equal(
    snapshot(prod).events.filter((event) => event.result === "partial").length,
    0,
  );
  assert.deepEqual(
    view(prod, "compute-settings")
      .sections.flatMap((s) => s.rows)
      .filter((r) => r.cells.Group === "Included")
      .map((r) => r.id),
    [worker],
  );
});
