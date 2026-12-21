// Every time shown in Iris carries its zone: local times end in the short zone
// name (PST, CET…), UTC times end in "UTC". Use these, never toLocaleString.
const unavailable = "Time unavailable";
const parse = (value) => {
  if (value == null || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function localTime(value, { seconds = false, year = true } = {}) {
  const date = parse(value);
  if (!date) return unavailable;
  return date.toLocaleString(undefined, {
    ...(year ? { year: "numeric" } : {}),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    timeZoneName: "short",
  });
}

export function utcTime(value, { seconds = false } = {}) {
  const date = parse(value);
  if (!date) return unavailable;
  return date.toISOString().slice(0, seconds ? 19 : 16).replace("T", " ") + " UTC";
}

// Data refreshed on a known cadence: stale past 2 missed windows, expired past 5.
export const STALE_AFTER = 2;
export const EXPIRED_AFTER = 5;
export function freshness(checkedAt, windowMs, now = Date.now()) {
  const date = parse(checkedAt);
  if (!date) return "expired";
  const age = now - date.getTime();
  return age <= STALE_AFTER * windowMs
    ? "fresh"
    : age <= EXPIRED_AFTER * windowMs
      ? "stale"
      : "expired";
}

export function age(checkedAt, now = Date.now()) {
  const date = parse(checkedAt);
  if (!date) return unavailable;
  const s = Math.max(0, Math.round((now - date.getTime()) / 1000));
  return s < 60 ? s + "s ago" : s < 3600 ? Math.round(s / 60) + "m ago" : Math.round(s / 3600) + "h ago";
}
