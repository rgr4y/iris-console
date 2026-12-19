// Domain builders return structured data. Only handlers and validators run on the server.
export function ensure(ok, message, code = 400) {
  if (!ok) throw Object.assign(new Error(message), { code });
}
export const roles = ["admin", "operator", "viewer", "finance"];
export const everyone = [...roles];
export const manage = ["admin", "operator"];
export const admin = ["admin"];
export const readers = ["admin", "operator", "viewer"];
export const option = (value, label = value) => ({ value, label });
export const select = (key, label, items, value, extra = {}) => {
  const options = items.map((x) => (typeof x === "string" ? option(x) : x));
  return {
    key,
    label,
    kind: "select",
    value: value ?? options[0]?.value ?? "",
    options,
    ...extra,
  };
};
export const text = (key, label, value = "", extra = {}) => ({
  key,
  label,
  kind: "text",
  value,
  ...extra,
});
export const number = (key, label, value, min, max, extra = {}) => ({
  key,
  label,
  kind: "number",
  value,
  min,
  max,
  ...extra,
});
export const toggle = (key, label, value = false, extra = {}) => ({
  key,
  label,
  kind: "toggle",
  value,
  ...extra,
});
export const action = (id, label, description, fields, run, extra = {}) => ({
  id,
  label,
  description,
  fields,
  run,
  roles: manage,
  ...extra,
});
export const row = (id, cells, extra = {}) => ({
  id: String(id),
  cells,
  ...extra,
});
export const section = (title, rows, extra = {}) => ({ title, rows, ...extra });
export const go = (label, view, scope) => ({
  label,
  view,
  ...(scope ? { scope } : {}),
});
export const launch = (label, action, values = {}) => ({
  label,
  action,
  values,
});
export const result = (title, detail, extra = {}) => ({
  title,
  detail,
  status: "verified",
  ...extra,
});
export const inspect = (title, detail, extra = {}) =>
  result(title, detail, { status: "inspected", ...extra });
export const slug = (v) => /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(v);
export const now = () => new Date().toISOString();
export function validate(fields, values) {
  ensure(
    values && typeof values === "object" && !Array.isArray(values),
    "Expected named fields.",
  );
  const visible = fields.filter(
    (f) => !f.when || values[f.when.key] === f.when.value,
  );
  const data = {};
  for (const key of Object.keys(values))
    ensure(
      visible.some((f) => f.key === key),
      "Remove unexpected or hidden fields.",
    );
  for (const f of visible) {
    const v = values[f.key];
    if (f.optional && (v === undefined || v === "")) {
      data[f.key] = "";
      continue;
    }
    const valid =
      f.kind === "number"
        ? Number.isFinite(v) && v >= (f.min ?? -1e9) && v <= (f.max ?? 1e9)
        : f.kind === "toggle"
          ? typeof v === "boolean"
          : typeof v === "string" &&
            v.trim().length > 0 &&
            v.length <= (f.kind === "textarea" ? 4096 : 320) &&
            !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(v);
    ensure(valid, "Check " + f.label + ".");
    if (f.kind === "select")
      ensure(
        f.options.some((o) => o.value === v),
        "Choose a valid " + f.label + ".",
      );
    if (f.kind === "date")
      ensure(
        /^\d{4}-\d\d-\d\d$/.test(v) &&
          Number.isFinite(Date.parse(v)) &&
          new Date(v).toISOString().slice(0, 10) === v,
        "Choose a valid date.",
      );
    if (f.kind === "time")
      ensure(/^([01]\d|2[0-3]):[0-5]\d$/.test(v), "Choose a valid time.");
    data[f.key] = typeof v === "string" && f.kind !== "select" ? v.trim() : v;
  }
  return data;
}
