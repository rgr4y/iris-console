import test from "node:test";
import assert from "node:assert/strict";
import { memoryStore, notificationsApi, notify } from "../server/notify.js";

const env = {
  IRIS_TELEGRAM_BOT_TOKEN: "123:synthetic",
  IRIS_APPRISE_URL: "http://apprise.invalid:8000/",
};

function fakeFetch(reply = () => ({ status: 200, body: { ok: true } })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const { status, body } = reply(url);
    return { ok: status < 300, status, json: async () => body };
  };
  return { calls, fetch };
}

const api = (store, body, action = "", options = {}) =>
  notificationsApi({
    store,
    method: body ? "POST" : "GET",
    action,
    body: body ?? {},
    actor: "owner@example.invalid",
    env,
    ...options,
  });

test("telegram and apprise adapters send the documented request shapes", async () => {
  const { calls, fetch } = fakeFetch();
  const results = await notify(
    [
      { id: "a", label: "Rob", type: "telegram", target: "4242", enabled: true },
      { id: "b", label: "Teams", type: "apprise", target: "ops", tag: "secrets", enabled: true },
      { id: "c", label: "Off", type: "telegram", target: "1", enabled: false },
    ],
    { title: "Approval needed", body: "SMS_DEV → true", link: "https://iris/#requests", type: "warning" },
    { env, fetch },
  );
  assert.deepEqual(results.map((r) => r.status), ["sent", "sent"]);
  assert.equal(calls[0].url, "https://api.telegram.org/bot123:synthetic/sendMessage");
  assert.equal(calls[0].body.chat_id, "4242");
  assert.equal(calls[0].body.text, "Approval needed\n\nSMS_DEV → true\n\nhttps://iris/#requests");
  assert.equal(calls[1].url, "http://apprise.invalid:8000/notify/ops");
  assert.deepEqual(calls[1].body, {
    title: "Approval needed",
    body: "SMS_DEV → true\n\nhttps://iris/#requests",
    type: "warning",
    tag: "secrets",
  });
});

test("delivery failures and missing configuration are reported, never thrown", async () => {
  const { fetch } = fakeFetch(() => ({ status: 400, body: { ok: false, description: "chat not found" } }));
  const channel = { id: "a", label: "Rob", type: "telegram", target: "1", enabled: true };
  const [failed] = await notify([channel], { title: "t" }, { env, fetch });
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /chat not found/);
  const [missing] = await notify([channel], { title: "t" }, { env: {}, fetch });
  assert.equal(missing.status, "not configured");
  const [dry] = await notify([channel], { title: "t" }, { env, fetch, dryRun: true });
  assert.equal(dry.status, "dry run");
});

test("settings validate targets and never accept a URL from the browser", async () => {
  const store = memoryStore();
  const add = (body) => api(store, body).catch((error) => ({ code: error.code }));
  assert.equal((await add({ type: "telegram", target: "https://evil.invalid", label: "x" })).code, 400);
  assert.equal((await add({ type: "apprise", target: "../admin", label: "x" })).code, 400);
  assert.equal((await add({ type: "webhook", target: "1", label: "x" })).code, 400);
  assert.equal((await add({ type: "telegram", target: "4242", label: "" })).code, 400);
  assert.equal((await add({ type: "telegram", target: "4242", label: "Rob", url: "x" })).code, 400);
  const added = await add({ type: "telegram", target: "4242", label: "Rob" });
  assert.equal(added.channels.length, 1);
  assert.equal(added.channels[0].addedBy, "owner@example.invalid");
  assert.equal((await add({ type: "telegram", target: "4242", label: "Again" })).code, 409);
  assert.deepEqual(added.available, { telegram: true, apprise: true });
});

test("test, toggle and remove act on one channel", async () => {
  const store = memoryStore();
  const { calls, fetch } = fakeFetch();
  const { channels } = await api(store, { type: "telegram", target: "4242", label: "Rob" });
  const id = channels[0].id;
  const tested = await api(store, {}, id + "/test", { fetch });
  assert.equal(tested.result.status, "sent");
  assert.match(calls[0].body.text, /Iris test notification/);
  assert.equal((await api(store, {}, id + "/toggle")).channels[0].enabled, false);
  assert.equal((await api(store, {}, id + "/remove")).channels.length, 0);
  await assert.rejects(api(store, {}, id + "/test"), { code: 404 });
});
