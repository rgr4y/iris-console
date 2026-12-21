<script setup lang="ts">
import type { ConsoleState } from "~~/shared/console";

type Channel = {
  id: string;
  type: "telegram" | "apprise";
  target: string;
  label: string;
  tag?: string;
  enabled: boolean;
  addedBy: string;
  added: string;
};
type Settings = {
  allowed: boolean;
  channels: Channel[];
  available: { telegram: boolean; apprise: boolean };
  dryRun: boolean;
};

const props = defineProps<{ state: ConsoleState }>();
const settings = ref<Settings | null>(null);
const hidden = ref(false);
const error = ref("");
const result = ref("");
const busy = ref(false);
const draft = reactive({ type: "telegram", target: "", label: "", tag: "" });
const typeItems = [
  { label: "Telegram", value: "telegram" },
  { label: "Apprise (Teams, Slack, email…)", value: "apprise" },
];

async function api(path = "", body?: object): Promise<Settings & { result?: { status: string; error?: string } }> {
  const headers: Record<string, string> = {
    "X-Iris-Demo-Actor": props.state.actor,
  };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/notifications" + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Request failed");
  return data;
}
async function run(path: string, body: object = {}) {
  busy.value = true;
  error.value = "";
  result.value = "";
  try {
    const data = await api(path, body);
    settings.value = data;
    if (data.result)
      result.value =
        data.result.status === "sent"
          ? "Test message sent."
          : data.result.status === "dry run"
            ? "Dry run: fixture listeners never deliver."
            : "Not sent: " + (data.result.error || data.result.status);
    return true;
  } catch (cause) {
    error.value = (cause as Error).message;
    return false;
  } finally {
    busy.value = false;
  }
}
async function add() {
  const body = {
    type: draft.type,
    target: draft.target.trim(),
    label: draft.label.trim(),
    ...(draft.type === "apprise" && draft.tag.trim() && { tag: draft.tag.trim() }),
  };
  if (await run("", body)) Object.assign(draft, { target: "", label: "", tag: "" });
}
onMounted(async () => {
  try {
    const data = await api();
    if (data.allowed) settings.value = data;
    else hidden.value = true;
  } catch (cause) {
    error.value = (cause as Error).message;
  }
});
const ready = (type: Channel["type"]) => settings.value?.available[type];
</script>

<template>
  <UPageCard
    v-if="!hidden"
    variant="subtle"
    description="Where Iris sends approval requests. Delivery failures never block a request."
    :as="{ title: 'h2' }"
    class="mt-4"
  >
    <template #title>
      <UIcon name="i-heroicons-bell" class="size-4" />Notifications
      <UBadge v-if="settings?.dryRun" variant="outline" color="neutral" class="ms-2"
        >Dry run</UBadge
      >
    </template>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <UAlert
      v-if="result"
      :color="result.startsWith('Not sent') ? 'warning' : 'info'"
      variant="subtle"
      :title="result"
    />
    <template v-if="settings">
      <p v-if="!settings.channels.length" class="text-sm text-muted">
        No channels yet. Add one below to get approval requests.
      </p>
      <div v-else class="divide-y divide-default">
        <div
          v-for="channel in settings.channels"
          :key="channel.id"
          class="flex flex-wrap items-center justify-between gap-2 py-3"
        >
          <div class="min-w-0">
            <p class="font-medium">
              {{ channel.label }}
              <UBadge
                :color="channel.enabled ? 'success' : 'neutral'"
                variant="subtle"
                class="ms-2"
                >{{ channel.enabled ? "On" : "Off" }}</UBadge
              >
            </p>
            <p class="text-sm text-muted wrap-anywhere">
              {{ channel.type === "telegram" ? "Telegram" : "Apprise" }} ·
              {{ channel.target }}{{ channel.tag ? " · tag " + channel.tag : "" }}
              <span v-if="!ready(channel.type)"> · server not configured</span>
            </p>
          </div>
          <div class="flex gap-2">
            <UButton
              variant="outline"
              :disabled="busy"
              :aria-label="'Send test to ' + channel.label"
              @click="run('/' + channel.id + '/test')"
              >Send test</UButton
            >
            <UButton
              variant="ghost"
              color="neutral"
              :disabled="busy"
              @click="run('/' + channel.id + '/toggle')"
              >{{ channel.enabled ? "Turn off" : "Turn on" }}</UButton
            >
            <UButton
              variant="ghost"
              color="error"
              :disabled="busy"
              :aria-label="'Remove ' + channel.label"
              @click="run('/' + channel.id + '/remove')"
              >Remove</UButton
            >
          </div>
        </div>
      </div>
      <div class="grid gap-3 sm:grid-cols-[12rem_1fr_1fr_auto] items-end">
        <UFormField label="Type">
          <USelect v-model="draft.type" :items="typeItems" class="w-full" />
        </UFormField>
        <UFormField
          :label="draft.type === 'telegram' ? 'Chat ID' : 'Apprise config key'"
          :hint="
            draft.type === 'telegram'
              ? 'Numeric ID, or @channel'
              : 'Key on the Apprise server'
          "
        >
          <UInput v-model="draft.target" class="w-full" />
        </UFormField>
        <UFormField label="Label">
          <UInput v-model="draft.label" placeholder="Rob's phone" class="w-full" />
        </UFormField>
        <UButton :loading="busy" @click="add">Add channel</UButton>
        <UFormField
          v-if="draft.type === 'apprise'"
          label="Tag (optional)"
          class="sm:col-start-2"
        >
          <UInput v-model="draft.tag" class="w-full" />
        </UFormField>
      </div>
    </template>
  </UPageCard>
</template>
