import { go, launch, row, section } from "../../server/lab/kit.js";
import { maintenanceJobs } from "./commands.js";

export function jobsView(ctx, runtime) {
  const records = runtime.commands.filter((run) => run.workload && run.source !== "Console");
  const definitions = maintenanceJobs.map(({ value, label }) => {
    const executions = records.filter((run) => run.workload === value);
    return row(value, { Job: label, Executions: String(executions.length), "Latest result": executions[0]?.status ?? "Never run" }, {
      links: [
        ...(value === "queue-depth" || (ctx.role === "admin" && ctx.scope.environment !== "Production")
          ? [launch("Review mock run", "runtime-command-run", { workload: value, ...(value === "index-rebuild" ? { target: "background" } : {}) })] : []),
        go("Execution history", "runtime-commands"),
      ],
    });
  });
  if (ctx.scope.id === "nd-prod" && ctx.scope.project === "notarydash") {
    for (const [name, task] of [
      ["notarydash-migrate", "Apply database migrations"],
      ["notarydash-artisan-down", "Enter Laravel maintenance mode"],
      ["notarydash-artisan-up", "Leave Laravel maintenance mode"],
    ]) {
      definitions.push(row(name, { Job: name, Task: task, Provider: "Cloud Run" }, {
        details: { project: ctx.scope.project, region: ctx.scope.region, job: name },
      }));
    }
  }
  return {
    id: "jobs", group: "Runtime", title: "Jobs",
    description: "Review reusable job definitions and their execution history in this environment.",
    sections: [section("Job definitions", definitions)], links: [go("Compute inventory", "compute")],
    actions: [],
  };
}
