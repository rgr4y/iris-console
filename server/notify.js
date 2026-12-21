// Notification channels: one notify() interface, several delivery adapters.
//
// Endpoints and credentials come only from the server environment:
//   IRIS_TELEGRAM_BOT_TOKEN  bot token for the Telegram adapter
//   IRIS_APPRISE_URL         base URL of an Apprise API server (Teams, Slack, email, ...)
//   IRIS_NOTIFY_ADMINS       comma-separated verified emails allowed to manage channels
//   IRIS_NOTIFY_FILE         optional path for the channel list (default below)
// The browser only supplies a Telegram chat ID or an Apprise config key, never a URL.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { check } from "./policy.js";

export const types = ["telegram", "apprise"];
const levels = ["info", "success", "warning", "failure"];
const limit = 20;

export function channelFile(env = process.env) {
  return (
    env.IRIS_NOTIFY_FILE ||
    join(homedir(), ".config", "iris-console", "notifications.json")
  );
}

export function fileStore(file) {
  return {
    load: () =>
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).channels : [],
    save: (channels) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file + ".tmp", JSON.stringify({ channels }, null, 2), {
        mode: 0o600,
      });
      renameSync(file + ".tmp", file);
    },
  };
}

export function memoryStore(channels = []) {
  return { load: () => structuredClone(channels), save: (next) => (channels = next) };
}

export function available(env = process.env) {
  return {
    telegram: Boolean(env.IRIS_TELEGRAM_BOT_TOKEN),
    apprise: Boolean(env.IRIS_APPRISE_URL),
  };
}

function text({ title, body, link }) {
  return [title, body, link].filter(Boolean).join("\n\n");
}

const adapters = {
  async telegram(channel, message, { env, fetch }) {
    const response = await fetch(
      "https://api.telegram.org/bot" +
        env.IRIS_TELEGRAM_BOT_TOKEN +
        "/sendMessage",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channel.target,
          text: text(message).slice(0, 4000),
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false)
      throw new Error("Telegram " + response.status + ": " + (data.description || "send failed"));
  },
  async apprise(channel, message, { env, fetch }) {
    const base = env.IRIS_APPRISE_URL.replace(/\/+$/, "");
    const response = await fetch(base + "/notify/" + encodeURIComponent(channel.target), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: message.title,
        body: [message.body, message.link].filter(Boolean).join("\n\n"),
        type: message.type,
        ...(channel.tag && { tag: channel.tag }),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Apprise " + response.status);
  },
};

// Deliver to every enabled channel. Failures are reported, never thrown, so a
// broken channel cannot block the request or decision that triggered it.
export async function notify(
  channels,
  { title, body, link, type = "info" },
  { env = process.env, fetch = globalThis.fetch, dryRun = false } = {},
) {
  const message = { title, body, link, type: levels.includes(type) ? type : "info" };
  const ready = available(env);
  return Promise.all(
    channels
      .filter((channel) => channel.enabled)
      .map(async (channel) => {
        const result = { id: channel.id, label: channel.label, type: channel.type };
        if (dryRun) return { ...result, status: "dry run" };
        if (!ready[channel.type]) return { ...result, status: "not configured" };
        try {
          await adapters[channel.type](channel, message, { env, fetch });
          return { ...result, status: "sent" };
        } catch (error) {
          return { ...result, status: "failed", error: error.message };
        }
      }),
  );
}

function validTarget(type, target) {
  return type === "telegram"
    ? /^-?\d{1,20}$|^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(target)
    : /^[A-Za-z0-9_-]{1,64}$/.test(target);
}

// Settings API: list, add, toggle, remove and test channels.
export async function notificationsApi({
  store,
  method,
  action,
  body,
  actor,
  env = process.env,
  fetch = globalThis.fetch,
  dryRun = false,
}) {
  const channels = store.load();
  const view = () => ({
    channels,
    available: available(env),
    dryRun,
  });
  if (method === "GET" && action === "") return view();
  check(method === "POST", 405, "Method not allowed");
  if (action === "") {
    const type = body.type;
    const target = typeof body.target === "string" ? body.target.trim() : "";
    const label = typeof body.label === "string" ? body.label.trim() : "";
    const tag = typeof body.tag === "string" ? body.tag.trim() : "";
    check(
      types.includes(type) &&
        validTarget(type, target) &&
        label.length >= 1 &&
        label.length <= 60 &&
        tag.length <= 60 &&
        Object.keys(body).every((key) => ["type", "target", "label", "tag"].includes(key)),
      400,
      type === "telegram"
        ? "Enter a numeric Telegram chat ID or @channel name and a label"
        : "Enter an Apprise config key and a label",
    );
    check(channels.length < limit, 409, "Channel limit reached");
    check(
      !channels.some((item) => item.type === type && item.target === target && (item.tag || "") === tag),
      409,
      "That channel already exists",
    );
    channels.push({
      id: randomUUID(),
      type,
      target,
      label,
      ...(tag && { tag }),
      enabled: true,
      addedBy: actor,
      added: new Date().toISOString(),
    });
    store.save(channels);
    return view();
  }
  const match = /^([0-9a-f-]{36})\/(test|toggle|remove)$/.exec(action);
  check(match, 404, "Unknown channel action");
  const [, id, verb] = match;
  const channel = channels.find((item) => item.id === id);
  check(channel, 404, "Unknown channel");
  if (verb === "remove") {
    store.save(channels.filter((item) => item.id !== id));
    return { ...view(), channels: store.load() };
  }
  if (verb === "toggle") {
    channel.enabled = !channel.enabled;
    store.save(channels);
    return view();
  }
  const [result] = await notify(
    [{ ...channel, enabled: true }],
    {
      title: "Iris test notification",
      body: "Sent from Iris by " + actor + ". This channel will receive secret change requests.",
      type: "info",
    },
    { env, fetch, dryRun },
  );
  return { ...view(), result };
}
