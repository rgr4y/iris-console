import { resources } from "../../server/fixtures.js";
import { ensure } from "../../server/lab/kit.js";
import { hasDeployment, isRunning } from "./common.js";

export function computeModel(ctx, runtime) {
  const { scope } = ctx;
  const config = (runtime.compute ??= { selected: [], states: {} });
  const deployed = hasDeployment(ctx);
  const active = isRunning(ctx);
  function workload(id, name, type, initial) {
    const state =
      !deployed || !active ? "Stopped" : (config.states[id] ?? initial);
    return { id, name, type, state };
  }
  const eligible = [
    workload(
      "web",
      scope.resource.split("/").at(-1),
      "Service",
      runtime.web?.capacity.min === 0 ? "Idle" : "Running",
    ),
    ...runtime.workers
      .filter((worker) => worker.status !== "Submitted")
      .map((worker) =>
        workload(
          "worker-" + worker.id,
          worker.id,
          "Worker pool",
          worker.min === 0 ? "Idle" : "Running",
        ),
      ),
  ];
  const pinned = scope.id === "nd-dev" && scope.project === "notarydash";
  if (pinned) {
    for (const item of resources) {
      if (
        ["notarydash-web", "notarydash-queue", "notarydash-reverb"].includes(
          item.id,
        )
      )
        continue;
      if (["Service", "Worker"].includes(item.kind))
        eligible.push(
          workload(
            item.id,
            item.id,
            item.kind === "Worker" ? "Worker pool" : "Service",
            "Running",
          ),
        );
    }
    const background = eligible.find((item) => item.id === "worker-background");
    if (background) background.name = "notarydash-queue";
  }
  const ids = new Set(eligible.map((item) => item.id));
  const selected = config.selected.filter((id) => ids.has(id));
  const workloads = [
    ...eligible,
    ...(pinned
      ? resources
          .filter((x) => x.kind === "VM")
          .map((x) => ({
            id: x.id,
            name: x.id,
            type: "VM instance",
            state: "Unknown",
          }))
      : []),
    ...(runtime.commands ?? [])
      .filter(
        (item) =>
          item.workload &&
          (item.source !== "Console" ||
            ctx.role === "admin" ||
            item.owner === ctx.role),
      )
      .map((item) => ({
        id: "execution-" + item.id,
        name: item.task + " · " + item.id,
        type: "Job execution",
        state: item.status === "Running" ? "Running" : "Finished",
        providerState: item.status,
      })),
  ];
  function admin() {
    ensure(ctx.role === "admin", "Administrator access required.", 403);
  }
  return {
    workloads,
    selected,
    save(values) {
      admin();
      ensure(
        Array.isArray(values) &&
          values.every((id) => ids.has(id)) &&
          new Set(values).size === values.length,
        "Select services and worker pools in this environment.",
      );
      config.selected = [...values];
    },
    apply(mode, failure = "none") {
      admin();
      ensure(["start", "stop"].includes(mode), "Unknown compute action.");
      ensure(deployed && active, "Resume the deployed environment first.", 409);
      ensure(selected.length, "Select at least one workload first.", 409);
      const desired = mode === "start" ? "Running" : "Stopped";
      const group = eligible.filter((item) => selected.includes(item.id));
      ensure(
        failure === "none" ||
          group.some((item) => item.id === failure && item.state !== desired),
        "Choose a selected workload that needs this change.",
      );
      return group.map((item) => {
        if (item.state === desired) return { ...item, outcome: "unchanged" };
        if (item.id === failure) return { ...item, outcome: "failed" };
        config.states[item.id] = desired;
        return { ...item, state: desired, outcome: "changed" };
      });
    },
  };
}
