import { ensure } from "../../server/lab/kit.js";

export const zones = [
  "UTC",
  "America/Los_Angeles",
  "America/Chicago",
  "America/New_York",
];
const day = 86_400_000;
const week = 7 * day;

function civil(instant, zone) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(
    format.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

export function fromLocal(date, time, zone) {
  ensure(zones.includes(zone), "Choose a supported timezone.");
  const wall = Date.parse(`${date}T${time}:00Z`);
  ensure(Number.isFinite(wall), "Choose a valid local date and time.");
  const differences = [wall - day, wall, wall + day].map((sample) => {
    const local = civil(sample, zone);
    return Date.parse(`${local.date}T${local.time}:00Z`) - sample;
  });
  const candidates = [...new Set(differences)]
    .map((difference) => wall - difference)
    .filter((instant) => {
      const local = civil(instant, zone);
      return local.date === date && local.time === time;
    });
  return candidates.length ? Math.min(...candidates) : null;
}

const localDate = (instant, zone) => civil(instant, zone).date;
export const utc = (instant) =>
  new Date(instant).toISOString().replace(".000Z", "Z");

function shift(date, n) {
  return new Date(Date.parse(date + "T00:00:00Z") + n * day)
    .toISOString()
    .slice(0, 10);
}

export function nextDaily(after, time, zone) {
  const date = localDate(after, zone);
  for (let n = 0; n < 3; n++) {
    const instant = fromLocal(shift(date, n), time, zone);
    if (instant !== null && instant > after) return instant;
  }
  throw new Error("Could not resolve next scheduler run.");
}

function occurrence(entry, n) {
  if (n < 0) return null;
  if (entry.kind === "once") return n === 0 ? entry.start : null;
  return fromLocal(shift(entry.date, n * 7), entry.time, entry.timezone);
}

export function windowAt(entry, clock) {
  const weekIndex = Math.floor((clock - entry.start) / week);
  for (const n of [weekIndex + 1, weekIndex, weekIndex - 1]) {
    const start = occurrence(entry, n);
    if (start === null) continue;
    const end = start + entry.duration * 60_000;
    if (start <= clock && clock < end) return { start, end };
  }
  return null;
}

export function nextWindow(entry, clock) {
  const weekIndex = Math.max(0, Math.floor((clock - entry.start) / week));
  for (const n of [weekIndex, weekIndex + 1, weekIndex + 2]) {
    const start = occurrence(entry, n);
    if (start !== null && start > clock) return start;
  }
  return null;
}

export const capacityWinner = (entries, id, clock) =>
  entries
    .filter((entry) => entry.target === id && windowAt(entry, clock))
    .sort(
      (a, b) =>
        (b.kind === "once") - (a.kind === "once") || b.serial - a.serial,
    )[0];
