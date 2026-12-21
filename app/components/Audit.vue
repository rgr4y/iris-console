<script setup lang="ts">
import { localTime } from "~/utils/time.mjs";
import type { AuditRecord } from "~~/shared/console";
const props = defineProps<{ entries: AuditRecord[] }>();
function scalingObject(detail: string) {
  try {
    const value = JSON.parse(detail);
    return value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).some((key) =>
        /^(minInstanceCount|maxInstanceCount|manualInstanceCount)$/.test(key),
      )
      ? value
      : null;
  } catch {
    return null;
  }
}
const items = computed(() =>
  props.entries.map((entry) => ({
    title: entry.actor + " · " + entry.target,
    date: localTime(entry.time),
    description: entry.detail,
    icon:
      ["Applied", "Approved"].includes(entry.status)
        ? "i-heroicons-check"
        : "i-heroicons-lock-closed",
    entry,
  })),
);
</script>
<template>
  <UCard>
    <h2 class="text-base font-semibold mb-4">Operator activity</h2>
    <UEmpty
      v-if="!items.length"
      variant="naked"
      icon="i-heroicons-clock"
      description="Changes and rejected actions will appear here."
    />
    <UTimeline v-else :items="items" class="wrap-anywhere">
      <template #title="{ item }"
        ><UBadge
          :color="
            ['Applied', 'Approved'].includes(item.entry.status)
              ? 'success'
              : item.entry.status === 'Requested'
                ? 'info'
                : 'warning'
          "
          variant="subtle"
          class="me-2"
          >{{ item.entry.status }}</UBadge
        >{{ item.title }}</template
      >
      <template #description="{ item }">
        <JsonResponse
          v-if="scalingObject(item.description)"
          :value="scalingObject(item.description)"
        />
        <p v-else>{{ item.description }}</p>
        <code class="text-xs"
          >{{ item.entry.method }} {{ item.entry.path }}</code
        >
      </template>
    </UTimeline>
  </UCard>
</template>
