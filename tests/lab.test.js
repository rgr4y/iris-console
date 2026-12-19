import test from "node:test";
import assert from "node:assert/strict";
import { startFixture } from "./helpers/fixture.js";

const scope = "nd-dev";
const values = {
  project: "notarydash",
  region: "us-west1",
  service: "notarydash-api",
};

test("sandbox authorizes scope, review and apply independently and verifies adoption once", async (t) => {
  const origin = await startFixture(t, 49173);
  const headers = {
    "X-Iris-Demo-Actor": "admin",
    "X-Iris-Sandbox": "isolated",
  };
  const get = (query, requestHeaders = headers) =>
    fetch(origin + "/api/lab" + query, { headers: requestHeaders });
  const send = (endpoint, version, body) =>
    fetch(origin + "/api/lab/" + endpoint, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "If-Match": String(version),
      },
      body: JSON.stringify(body),
    });
  const read = async (role, selectedScope = scope) => {
    const res = await get(`?role=${role}&scope=${selectedScope}`);
    assert.equal(res.status, 200);
    return res.json();
  };
  const denied = async (request, status) => {
    const res = await request;
    assert.equal(res.status, status);
    assert.match((await res.json()).error.message, /\S/);
  };
  const applicationView = (snapshot) =>
    snapshot.views.find(({ id }) => id === "applications");
  const matchingMappings = (snapshot) =>
    applicationView(snapshot)
      .sections.find(({ title }) => title === "Service mappings")
      ?.rows.filter(({ cells }) => cells.Service === values.service) ?? [];

  const initial = await read("operator");
  assert.equal(initial.scope.id, scope);
  assert.equal(initial.scope.project, values.project);
  assert.equal(initial.scope.region, values.region);
  assert.ok(initial.scope.revision);
  assert.equal(matchingMappings(initial).length, 0);
  console.log("Read the operator's explicit development scope");

  const admin = await read("admin", "ac-dev");
  assert.equal(admin.scope.project, "acme-labs");
  const viewer = await read("viewer");
  assert.equal(
    viewer.views
      .flatMap(({ actions }) => actions)
      .some(({ id }) => id === "adopt"),
    false,
  );

  await denied(get("?role=operator", { "X-Iris-Demo-Actor": "admin" }), 403);
  await denied(get("?role=operator&scope=ac-dev"), 403);
  await denied(get("?role=viewer&scope=nd-prod"), 403);
  const review = { role: "operator", scope, action: "adopt", values };
  await denied(
    send("review", initial.version, { ...review, role: "viewer" }),
    403,
  );
  await denied(
    send("review", initial.version, {
      ...review,
      values: { ...values, service: 42 },
    }),
    400,
  );
  await denied(
    send("review", initial.version, {
      ...review,
      values: { ...values, unexpected: true },
    }),
    400,
  );
  console.log("Rejected out-of-scope, cross-role and malformed requests");

  const response = await send("review", initial.version, review);
  assert.equal(response.status, 200);
  const draft = await response.json();
  assert.ok(draft.id);
  assert.match(JSON.stringify(draft), /notarydash-api/);
  assert.equal(matchingMappings(await read("operator")).length, 0);
  const apply = { role: review.role, scope, id: draft.id };
  await denied(
    send("apply", initial.version, { ...apply, role: "viewer" }),
    403,
  );
  await denied(
    send("apply", initial.version, { ...apply, scope: "nd-prod" }),
    403,
  );

  const applied = await send("apply", initial.version, apply);
  assert.equal(applied.status, 200);
  assert.equal((await applied.json()).status, "verified");
  const next = await read("operator");
  assert.ok(next.version > initial.version);
  assert.equal(matchingMappings(next).length, 1);
  const adoptionEvents = (snapshot) =>
    snapshot.events.filter((event) => event.action === "adopt");
  assert.equal(adoptionEvents(next).length, 1);
  assert.equal(adoptionEvents(next)[0].scope, scope);
  assert.equal(adoptionEvents(next)[0].role, "operator");
  console.log("Verified the mapping and audit entry in the selected scope");

  await denied(send("review", initial.version, review), 409);
  await denied(send("apply", initial.version, apply), 409);
  await denied(send("apply", next.version, apply), 409);
  const final = await read("operator");
  assert.equal(final.version, next.version);
  assert.equal(matchingMappings(final).length, 1);
  assert.equal(adoptionEvents(final).length, 1);
  const acme = await read("admin", "ac-dev");
  assert.equal(matchingMappings(acme).length, 0);
  assert.equal(adoptionEvents(acme).length, 0);
  console.log(
    "Rejected stale versions and replay without cross-account effects",
  );
});
