import {
  ensure,
  manage,
  readers,
  select,
  option,
  number,
} from "../../server/lab/kit.js";

export const stopped = "Resume this environment first.";
export const notDeployed = "Deploy this environment before running workloads.";
export const hasDeployment = (ctx) =>
  Boolean(ctx.scope.deployed) && ctx.scope.revision !== "Not deployed";
export const isRunning = (ctx) => ctx.scope.status !== "Stopped";
export const runningOnly = (ctx) => (isRunning(ctx) ? undefined : stopped);
export function requireRunning(ctx) {
  ensure(isRunning(ctx), stopped, 409);
}
export const executionDisabled = (ctx) =>
  runningOnly(ctx) ?? (hasDeployment(ctx) ? undefined : notDeployed);
export function requireDeployment(ctx) {
  requireRunning(ctx);
  ensure(hasDeployment(ctx), notDeployed, 409);
}
export const canWrite = (ctx) => manage.includes(ctx.role);
export const read = { roles: readers, readOnly: true };
export const variants = () =>
  select(
    "outcome",
    "Sandbox observation",
    [
      option("ok", "Read-back succeeds"),
      option("failed", "Request rejected"),
      option("unknown", "No provider response"),
    ],
    "ok",
  );

export function checkedOutcome(outcome, target) {
  const failures = {
    failed: [
      "Request rejected",
      "The fixture rejected the request. The previous settings remain active.",
    ],
    unknown: [
      "Read-back unavailable",
      "No result was available from the fixture. The sandbox retained its previous state.",
    ],
  };
  if (Object.hasOwn(failures, outcome))
    return {
      status: outcome,
      title: failures[outcome][0],
      detail: failures[outcome][1],
      facts: { Target: target },
    };
}

export function integer(value, min, max, label) {
  ensure(
    Number.isInteger(value) && value >= min && value <= max,
    `${label} must be a whole number from ${min} to ${max}.`,
  );
}
export function bounds(min, max, floor = 0) {
  integer(min, floor, 10, "Minimum replicas");
  integer(max, 1, 10, "Maximum replicas");
  ensure(min <= max, "Minimum replicas cannot exceed the maximum.");
}
export function replicaFields(min, max, floor = 0) {
  return [
    number("min", "Minimum replicas", min, floor, 10),
    number("max", "Maximum replicas", max, 1, 10),
  ];
}
export function find(items, id, label) {
  const item = items.find((item) => item.id === id);
  ensure(item, `Choose a ${label} in this environment.`, 404);
  return item;
}
export function choices(items, labelKey = "id") {
  return items.map((item) => option(item.id, item[labelKey]));
}
export function scopeFacts(ctx) {
  const { scope } = ctx;
  return {
    Project: scope.project,
    Region: scope.region,
    Environment: scope.environment,
    Resource: scope.resource,
  };
}
export function target(ctx, collection, id) {
  return `projects/${ctx.scope.project}/locations/${ctx.scope.region}/${collection}/${id}`;
}
