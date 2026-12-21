import { readerToken } from "./run-inventory.js";

const location = "projects/notarydash/locations/us-west1";
const jobs = new Set([
  "notarydash-migrate",
  "notarydash-artisan-up",
  "notarydash-artisan-down",
]);
const run = "https://run.googleapis.com/v2/";
const troubleshoot =
  "https://policytroubleshooter.googleapis.com/v3/iam:troubleshoot";
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function resource(job) {
  if (!jobs.has(job)) fail(404, "Unknown job");
  return location + "/jobs/" + job;
}
async function googleRequest(url, method, data) {
  const expected = process.env.IRIS_JOB_RUNNER_EMAIL || "";
  if (!/^[a-z][a-z0-9-]+@notarydash\.iam\.gserviceaccount\.com$/.test(expected))
    fail(503, "Job runner is not configured");
  try {
    // Impersonates the runner from ADC (or uses it directly when ADC is the runner).
    // Explicit fetch avoids automatic retry or authentication replay of jobs.run.
    const token = await readerToken(expected);
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) fail(502, "Job provider rejected request");
    return await res.json();
  } catch {
    fail(502, "Job provider unavailable");
  }
}
export function createJobProvider(request = googleRequest, env = process.env) {
  function requireProjectNumber() {
    if (!/^[1-9][0-9]{0,19}$/.test(env.IRIS_JOB_PROJECT_NUMBER || ""))
      fail(503, "Configure the verified job project number");
  }
  const locations = [location];
  locations.push(
    "projects/" + env.IRIS_JOB_PROJECT_NUMBER + "/locations/us-west1",
  );
  function validChild(name, parent, pattern) {
    return (
      typeof name === "string" &&
      locations.some((region) => {
        const prefix = region + "/" + parent + "/";
        return (
          name.startsWith(prefix) && pattern.test(name.slice(prefix.length))
        );
      })
    );
  }
  const validOperation = (name) =>
    validChild(name, "operations", /^[a-zA-Z0-9_-]+$/);
  return {
    async authorize(email, job) {
      const target = resource(job);
      requireProjectNumber();
      let grants;
      try {
        grants = JSON.parse(env.IRIS_JOB_GRANTS || "{}");
      } catch {
        fail(503, "Invalid job grants");
      }
      if (
        typeof email !== "string" ||
        !Object.hasOwn(grants || {}, email) ||
        !Array.isArray(grants[email]) ||
        !grants[email].includes(job)
      )
        fail(403, "Missing job grant");
      const result = await request(troubleshoot, "POST", {
        accessTuple: {
          principal: email,
          fullResourceName: "//run.googleapis.com/" + target,
          permission: "run.jobs.run",
        },
      });
      if (result.overallAccessState !== "CAN_ACCESS")
        fail(403, "Job permission could not be verified");
      return true;
    },
    async latest(job) {
      const target = resource(job);
      requireProjectNumber();
      const data = await request(run + target, "GET");
      if (!validChild(data.name, "jobs", new RegExp("^" + job + "$")))
        fail(502, "Job target mismatch");
      const last = data.latestCreatedExecution;
      if (!last?.name) return null;
      if (!validChild(last.name, "jobs/" + job + "/executions", /^[a-z0-9-]+$/))
        fail(502, "Execution target mismatch");
      return {
        execution: last.name,
        createdAt: last.createTime ?? null,
        completedAt: last.completionTime ?? null,
        state:
          {
            EXECUTION_SUCCEEDED: "succeeded",
            EXECUTION_FAILED: "failed",
            EXECUTION_CANCELLED: "cancelled",
            EXECUTION_RUNNING: "running",
            EXECUTION_PENDING: "pending",
          }[last.completionStatus] ?? (last.completionTime ? "unknown" : "running"),
      };
    },
    async start(job) {
      const target = resource(job);
      requireProjectNumber();
      const result = await request(run + target + ":run", "POST", {});
      if (!validOperation(result.name))
        fail(502, "Job submission outcome unknown");
      return result.name;
    },
    async status(job, operation) {
      resource(job);
      requireProjectNumber();
      if (!validOperation(operation)) fail(400, "Invalid job operation");
      const op = await request(run + operation, "GET");
      if (op.name !== operation) fail(502, "Invalid operation response");
      if (op.done && op.error)
        return { state: op.error.code === 1 ? "cancelled" : "failed" };
      const execution = op.response?.name ?? op.metadata?.name;
      if (!execution) return { state: op.done ? "unknown" : "pending" };
      if (!validChild(execution, "jobs/" + job + "/executions", /^[a-z0-9-]+$/))
        fail(502, "Execution target mismatch");
      const data = await request(run + execution, "GET");
      if (data.name !== execution) fail(502, "Execution target mismatch");
      const completed = data.conditions?.find((c) => c.type === "Completed");
      const state =
        completed?.state === "CONDITION_SUCCEEDED"
          ? "succeeded"
          : completed?.state === "CONDITION_FAILED"
            ? Number(data.cancelledCount) > 0
              ? "cancelled"
              : "failed"
            : data.completionTime
              ? "unknown"
              : data.startTime
                ? "running"
                : "pending";
      return { state, execution };
    },
  };
}
let provider;
const configured = () => (provider ??= createJobProvider());
export const authorize = (email, job) => configured().authorize(email, job);
export const start = (job) => configured().start(job);
export const status = (job, operation) => configured().status(job, operation);
export const latest = (job) => configured().latest(job);
