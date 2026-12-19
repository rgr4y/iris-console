import { ensure } from "../../server/lab/kit.js";

const bounds = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
function field(value, [min, max]) {
  const accepted = new Set();
  for (const part of value.split(",")) {
    const match = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
    ensure(match, "Use numeric cron values, ranges, lists or steps.");
    const [, span, rawStep] = match;
    const step = rawStep === undefined ? 1 : Number(rawStep);
    const [start, end = rawStep ? max : start] =
      span === "*" ? [min, max] : span.split("-").map(Number);
    ensure(
      start >= min &&
        end <= max &&
        start <= end &&
        step >= 1 &&
        step <= max - min + 1,
      "Cron field is out of range.",
    );
    for (let next = start; next <= end; next += step) accepted.add(next);
  }
  return [...accepted].sort((a, b) => a - b);
}
export function nextCron(expression, current = Date.now()) {
  const fields = expression.trim().split(/\s+/);
  ensure(
    fields.length === 5,
    "Use five UTC cron fields: minute, hour, day of month, month and weekday.",
  );
  const [minutes, hours, monthDays, months, weekDays] = fields.map(
    (value, index) => field(value, bounds[index]),
  );
  const [, , daysField, , weekField] = fields;
  const date = new Date(current);
  date.setUTCHours(0, 0, 0, 0);
  for (
    let offset = 0;
    offset <= 8 * 366;
    offset++, date.setUTCDate(date.getUTCDate() + 1)
  ) {
    if (!months.includes(date.getUTCMonth() + 1)) continue;
    const day = monthDays.includes(date.getUTCDate());
    const weekday =
      weekDays.includes(date.getUTCDay()) ||
      (date.getUTCDay() === 0 && weekDays.includes(7));
    const eligible =
      daysField === "*" || weekField === "*" ? day && weekday : day || weekday;
    if (!eligible) continue;
    const midnight = date.getTime();
    for (const hour of hours)
      for (const minute of minutes) {
        const candidate = midnight + 60_000 * (60 * hour + minute);
        if (candidate > current) return new Date(candidate).toISOString();
      }
  }
  ensure(false, "No matching UTC run in the next eight years.");
}
