import test from "node:test";
import assert from "node:assert/strict";
import { createLab } from "../server/lab/engine.js";

// Check the same projections reviewed in the story guide, including a second read after apply.
function scenario() {
  const lab = createLab();
  const url = (path) => new URL("http://fixture.invalid/api/lab" + path);
  const read = (scope = "nd-dev", role = "admin") =>
    lab("GET", url("?role=" + role + "&scope=" + scope));
  const card = (slot) =>
    read().stack.find((r) => (r.slot || r.id) === "notarydash-" + slot);
  function apply(action, input = {}) {
    const snapshot = read();
    const op = snapshot.views
      .flatMap((v) => v.actions)
      .find((a) => a.id === action);
    assert(op && !op.disabled, action);
    const values = Object.fromEntries(
      op.fields.map((f) => [f.key, input[f.key] ?? f.value]),
    );
    for (const f of op.fields)
      if (f.when && values[f.when.key] !== f.when.value) delete values[f.key];
    const who = { role: "admin", scope: snapshot.scope.id };
    const version = String(snapshot.version);
    const draft = lab(
      "POST",
      url("/review"),
      { ...who, action, values },
      version,
    );
    const result = lab(
      "POST",
      url("/apply"),
      { ...who, id: draft.id },
      version,
    );
    assert(["verified", "pending"].includes(result.status), action);
    return result;
  }
  return { read, card, apply };
}
test("stack shows the authorized attachments only, including detaching and restoring Reverb", () => {
  const { read, card, apply } = scenario();
  assert.equal(read("ac-dev").stack, undefined);
  assert.equal(read("nd-prod").stack, undefined);
  assert.equal(read("nd-dev", "finance").stack, undefined);
  for (const slot of ["prod", "cache", "storage", "reverb"]) {
    const resource = card(slot).id;
    assert.ok(resource);
    apply("dependency-stage", { resource, mode: "Detach" });
    assert.equal(card(slot).id, resource);
    apply("dependency-apply");
    assert.equal(card(slot), undefined, slot + " remained after detaching");
    apply("dependency-stage", { resource, mode: "Attach" });
    apply("dependency-apply");
    assert.equal(card(slot).id, resource);
  }
});
test("stack follows active web and worker limits without using utilization percentages as machine specs", () => {
  const { read, card, apply } = scenario();
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const window = {
    date: tomorrow,
    timezone: "UTC",
    time: "09:00",
    duration: 60,
    min: 5,
    max: 7,
  };
  const initial = [card("web"), card("queue")];
  for (const [name, target] of [
    ["web-peak", "web"],
    ["jobs-peak", "worker/background"],
  ]) {
    apply("runtime-capacity-create", { ...window, name, target });
  }
  assert.deepEqual([card("web"), card("queue")], initial);
  apply("runtime-schedule-clock", { ...window, time: "09:30" });
  const rows = read()
    .views.find((v) => v.id === "runtime-schedules")
    .sections.find((s) => s.title === "Effective compute capacity").rows;
  for (const [i, slot] of ["web", "queue"].entries()) {
    const row = card(slot);
    const schedule = rows.find(
      (r) => r.id === (i ? "worker/background" : "web"),
    );
    assert.equal(row.min + "–" + row.max, schedule.cells.Effective);
    assert.deepEqual([row.raw.min, row.raw.max, row.health.units], [5, 7, 5]);
    assert.equal(row.cpu, initial[i].cpu);
    assert.equal(row.memory, initial[i].memory);
  }
  apply("runtime-environment-lifecycle");
  assert.equal(card("web").health.units, 0);
  assert.equal(card("queue").health.units, 0);
  assert.deepEqual(card("web").raw.traffic, {});
  apply("runtime-environment-lifecycle");
  assert.equal(card("queue").health.units, 5);
  apply("runtime-schedule-clock", { ...window, time: "10:00" });
  assert.deepEqual([card("web"), card("queue")], initial);
});
