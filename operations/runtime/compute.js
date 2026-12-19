import {
  action,
  admin,
  go,
  option,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { hasDeployment, isRunning } from "./common.js";
import { computeModel } from "./compute-model.js";

const targetLabel = (workload) => workload.name + " (" + workload.id + ")";

export function computeView(ctx, runtime) {
  const { workloads, selected, apply } = computeModel(ctx, runtime);
  const group = workloads.filter((workload) => selected.includes(workload.id));
  const target = [ctx.scope.project, ctx.scope.environment].join(" / ");

  return {
    id: "compute",
    group: "Runtime",
    title: "Compute",
    description:
      "Workloads in this environment, including idle and stopped resources.",
    sections: [
      section(
        "Workload inventory",
        workloads.map((workload) =>
          row(
            workload.id,
            { Name: workload.name, Type: workload.type },
            {
              status: workload.state,
              details: workload,
            },
          ),
        ),
      ),
    ],
    links: [go("Environment compute settings", "compute-settings")],
    actions: ["stop", "start"].map((verb) => {
      const label = verb === "stop" ? "Stop" : "Start";
      const desired = verb === "stop" ? "Stopped" : "Running";
      const pending = group.filter((workload) => workload.state !== desired);
      return action(
        "compute-group-" + verb,
        label + " selected workloads",
        label + " the saved workloads together in this simulation.",
        [
          select(
            "failure",
            "Simulated failure",
            [
              option("none", "No failure"),
              ...pending.map((workload) =>
                option(workload.id, targetLabel(workload)),
              ),
            ],
            "none",
          ),
        ],
        ({ failure }) => {
          const outcomes = apply(verb, failure);
          const failed = outcomes.filter(
            (item) => item.outcome === "failed",
          ).length;
          const status =
            failed === 0
              ? "verified"
              : failed === outcomes.length
                ? "failed"
                : "partial";
          const title =
            "Simulated workload " +
            verb +
            {
              verified: " complete",
              failed: " failed",
              partial: " partially completed",
            }[status];
          return result(
            title,
            failed
              ? "The rejected workload kept its previous state. Review the group again to retry."
              : "All selected workloads reached the requested state.",
            {
              status,
              facts: Object.fromEntries(
                outcomes.map((item) => [
                  targetLabel(item),
                  item.outcome === "failed"
                    ? "Failed · remains " + item.state
                    : item.outcome === "unchanged"
                      ? "Already " + item.state.toLowerCase()
                      : item.state,
                ]),
              ),
            },
          );
        },
        {
          roles: admin,
          disabled:
            !hasDeployment(ctx) || !isRunning(ctx)
              ? "Resume the deployed environment first."
              : !group.length
                ? "Choose at least one workload in Settings."
                : !pending.length
                  ? "All selected workloads are already " +
                    desired.toLowerCase() +
                    "."
                  : undefined,
          preview: ({ failure }) => ({
            target,
            changes: Object.fromEntries(
              group.map((workload) => [
                targetLabel(workload),
                workload.id === failure
                  ? "Simulated rejection · remains " + workload.state
                  : workload.state === desired
                    ? "Already " + desired.toLowerCase()
                    : workload.state + " → " + desired,
              ]),
            ),
          }),
        },
      );
    }),
  };
}
