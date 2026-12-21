<script setup lang="ts">
import type { ConsoleState } from "~~/shared/console";
import { ref, computed } from "vue";
const props = defineProps<{ state: ConsoleState }>();
const live = computed(() => props.state.iamMode === "google");
const keys = ["run.services.get", "run.services.update", "run.revisions.list"];
const descriptions: Record<string, string> = {
  "run.services.get": "View a Google Cloud Run service and its configuration.",
  "run.services.update":
    "Update a Google Cloud Run service and its configuration.",
  "run.revisions.list": "List revisions of a Google Cloud Run service.",
};
const result = ref<string[] | null>(null),
  error = ref(""),
  pending = ref(false);
async function run() {
  pending.value = true;
  result.value = null;
  error.value = "";
  try {
    const response = await fetch(
      "/v2/projects/notarydash/locations/us-west1/services/notarydash-web:testIamPermissions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(props.state.preview
            ? {}
            : { "X-Iris-IAM": live.value ? "google" : "fixture" }),
          ...(live.value ? {} : { "X-Iris-Demo-Actor": props.state.actor }),
          ...(props.state.preview ? { "X-Iris-Preview": "isolated" } : {}),
        },
        body: JSON.stringify({ permissions: keys }),
      },
    );
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error.message);
    result.value = payload.permissions;
  } catch (err) {
    error.value = err instanceof Error ? err.message : "IAM check failed.";
  } finally {
    pending.value = false;
  }
}
</script>
<template>
  <UPageCard variant="subtle" class="mt-4 tint tint-sky">
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="font-semibold"><UIcon name="i-heroicons-shield-check" class="size-4" />IAM permission check</h2>
        <UBadge :color="live ? 'warning' : 'neutral'" variant="subtle">{{
          live ? "Live Google API" : "Fixture"
        }}</UBadge>
      </div>
      <p class="text-muted">notarydash-web · us-west1 · Read-only check</p>
      <UAlert
        v-if="live"
        color="warning"
        title="Uses the Google credential supplied at startup."
        description="Switching demo identities has no effect on this result. Resource operations stay simulated."
      />
      <p v-else>Testing the simulated IAM ceiling for {{ state.actor }}.</p>
      <UButton
        class="self-start"
        :loading="pending"
        :disabled="pending"
        @click="run"
        >{{ live ? "Check Google IAM" : "Check fixture permissions" }}</UButton
      >
      <UAlert v-if="error" color="error" :title="error" />
      <div v-if="result" role="status">
        <div
          v-for="key in keys"
          :key="key"
          class="flex flex-wrap justify-between gap-2 border-t border-default py-2"
        >
          <span
            ><PermissionHelp :permission="key" :description="descriptions[key]"
              ><code>{{ key }}</code></PermissionHelp
            ></span
          >
          <UBadge
            :color="result.includes(key) ? 'success' : 'neutral'"
            variant="soft"
            >{{ result.includes(key) ? "Granted" : "Not returned" }}</UBadge
          >
        </div>
        <small class="text-muted"
          >An empty result can also mean the resource is unavailable. This check
          does not grant access.</small
        >
      </div>
    </div>
  </UPageCard>
</template>
