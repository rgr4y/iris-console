import {
  action,
  admin,
  go,
  result,
  row,
  section,
  toggle,
} from "../../server/lab/kit.js";
import { computeModel } from "./compute-model.js";

export function computeSettingsView(ctx, state) {
  const model = computeModel(ctx, state);
  const eligible = model.workloads.filter((w) =>
    ["Service", "Worker pool"].includes(w.type),
  );
  const included = eligible.filter((w) => model.selected.includes(w.id));
  const names = (items) => items.map((w) => w.name).join(", ") || "None";
  const chosen = (values) =>
    eligible.filter((_, index) => values["target" + index] === true);
  const target = [ctx.scope.project, ctx.scope.environment].join(" / ");
  const configure = action(
    "compute-group-configure",
    "Choose workloads",
    "Save the stop/start group for this environment.",
    eligible.map((w, i) =>
      toggle("target" + i, w.name, model.selected.includes(w.id), {
        description: w.type,
      }),
    ),
    (values) => {
      model.save(chosen(values).map((w) => w.id));
      return result("Workload group saved", names(chosen(values)));
    },
    {
      roles: admin,
      preview: (values) => ({
        target,
        changes: { Before: names(included), After: names(chosen(values)) },
      }),
    },
  );
  return {
    id: "compute-settings",
    group: "Settings",
    title: "Workload groups",
    description:
      "Choose which services and worker pools stop and start together in this environment.",
    status: "Simulated",
    facts: { Environment: ctx.scope.environment, Project: ctx.scope.project },
    links: [go("Compute", "compute")],
    sections: [
      section(
        "Environment workloads",
        eligible.map((w) =>
          row(w.id, {
            Workload: w.name,
            Type: w.type,
            State: w.state,
            Group: model.selected.includes(w.id) ? "Included" : "Excluded",
          }),
        ),
        { empty: "No eligible services or workers in this environment." },
      ),
    ],
    actions: [configure],
  };
}
