import type { Action, Field, Scope, Values } from "~~/shared/lab";

// The server supplies the shape and validates every active field. Only the
// settings named here move behind a disclosure. A new field stays visible.
const optionalSettings: Record<string, string[]> = {
  "runtime-worker-create": ["cpu", "memory", "min", "max", "sleep", "outcome"],
  "db-new": ["tier", "storage", "retention", "minimum", "maximum"],
  "new-stage": [
    "color",
    "compute",
    "database",
    "cache",
    "sockets",
    "storage",
    "email",
  ],
  "create-preview-rule": [
    "database",
    "compute",
    "sockets",
    "email",
    "cache",
    "storage",
    "secret",
    "monitoring",
    "wildcard",
  ],
};

// Preview automation uses server identifiers in its selects. Keep the
// request values intact and spell those identifiers out in the summary.
function resourceValue(field: Field, values: Values) {
  const selected = values[field.key];
  const label =
    field.options?.find((o) => o.value === selected)?.label ?? String(selected);
  switch (label) {
    case "new scale-to-zero":
      return "New · scale to zero";
    case "scale-to-zero":
      return "Scale to zero";
    case "current":
      return "Current capacity";
    case "sink":
      return "Sandbox sink";
    default:
      return label.charAt(0).toUpperCase() + label.slice(1);
  }
}

export function resourceForm(
  action: Action,
  fields: Field[],
  values: Values,
  scope: Scope,
) {
  const optional = optionalSettings[action.id] ?? [];
  const settings = fields.filter((field) => optional.includes(field.key));
  const shared = settings.filter((field) =>
    /^shared\b/i.test(String(values[field.key])),
  );
  const stage = action.id === "new-stage";
  const approval =
    stage && shared.length
      ? fields.find((field) => field.key === "reuse")
      : undefined;
  const primary = fields.filter(
    (field) => !settings.includes(field) && !(stage && field.key === "reuse"),
  );
  const blocked = Boolean(
    stage &&
    shared.length &&
    (values.mode === "Blank" || !approval || values.reuse !== true),
  );
  const warnings: string[] = [];
  let summary = "";
  let description = "";
  let resources: { label: string; value: string }[] = [];
  const v = values;
  switch (action.id) {
    case "runtime-worker-create": {
      description =
        "Choose what runs in the background and give this pool a name.";
      const size = Number(v.memory);
      const memory =
        size && size % 1024 === 0 ? size / 1024 + " GiB" : v.memory + " MiB";
      const range = v.min === v.max ? v.min : v.min + "–" + v.max;
      summary = [
        v.cpu + " vCPU",
        memory,
        range + (range === 1 ? " worker" : " workers"),
        v.sleep ? "Sleeps with the app" : "Always on",
      ].join(" · ");
      if (v.outcome !== "ok") {
        const option = settings
          .find((f) => f.key === "outcome")
          ?.options?.find((o) => o.value === v.outcome);
        warnings.push("Simulated result · " + (option?.label ?? v.outcome));
      }
      break;
    }
    case "db-new":
      description =
        "Create a private database with automatic backups. You can connect it to an app later.";
      summary = [
        v.tier,
        v.storage + " GB storage",
        v.retention + (v.retention === 1 ? " day" : " days") + " of backups",
        ...(settings.some((f) => f.key === "minimum")
          ? [v.minimum + "–" + v.maximum + " compute units"]
          : []),
      ].join(" · ");
      if (v.region !== scope.region)
        warnings.push(
          "This database will be outside the app’s region (" +
            scope.region +
            ").",
        );
      break;
    case "new-stage":
    case "create-preview-rule":
      description = stage
        ? "Copy this environment’s configuration or start fresh. Secrets and external senders stay disconnected."
        : "Matching pull requests can create previews automatically. Choose when to remove them.";
      resources = settings
        .filter(
          (field) =>
            ["compute", "database", "cache", "email"].includes(field.key) ||
            (field.value !== v[field.key] &&
              !["secret", "wildcard"].includes(field.key)),
        )
        .map((field) => ({
          label: field.label,
          value: resourceValue(field, v),
        }));
      if (shared.length)
        warnings.push(
          "Uses shared resources · " + shared.map((f) => f.label).join(", "),
        );
      if (stage && shared.length && v.mode === "Blank")
        warnings.push(
          "A blank environment must use isolated resources. Remove sharing or select Replicate.",
        );
      if (!stage && v.secret !== "none")
        warnings.push("New previews will use the selected secret reference.");
      if (!stage && v.wildcard)
        warnings.push("Wildcard HTTPS will be enabled for new previews.");
      break;
  }
  return {
    primary,
    settings,
    description,
    summary,
    resources,
    warnings,
    approval,
    blocked,
  };
}
