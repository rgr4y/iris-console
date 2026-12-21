<script setup lang="ts">
import type { Link, Row, Section } from "~~/shared/lab";
const props = defineProps<{ section: Section; activeEnvironment?: string }>();
const emit = defineEmits<{ follow: [link: Link] }>();
const detail = shallowRef<Row>();
const opener = useDialogOpener();
function inspect(row: Row, target: EventTarget | null) {
  opener.remember(target);
  detail.value = row;
}
function summaryCells(row: Row) {
  return Object.entries(row.cells).filter(
    ([label, value]) => label !== "Status" || value !== row.status,
  );
}
function directLinks(row: Row) {
  return (row.links ?? []).filter(
    (link, index) =>
      (index === 0 || link.label === "Inspect phases") &&
      !(row.id === props.activeEnvironment && link.scope === row.id),
  );
}
function moreLinks(row: Row) {
  const first = directLinks(row);
  return (row.links ?? [])
    .filter(
      (link) =>
        !first.includes(link) &&
        !(
          row.id === props.activeEnvironment &&
          link.view === "applications" &&
          link.scope === row.id
        ),
    )
    .map((link) => ({
      label: link.label,
      onSelect: () => emit("follow", link),
    }));
}
const summary = computed(() => {
  const row = detail.value;
  if (!row) return {};
  const info: Record<string, unknown> = { ...row.cells };
  if (props.activeEnvironment && row.details) {
    const { requests, errorRate, deployed, previews } = row.details;
    Object.assign(info, {
      Requests: requests,
      "Error rate": errorRate,
      "Last deployment": deployed,
      Previews: previews,
    });
  }
  return info;
});
</script>

<template>
  <UCard :ui="{ body: 'p-4 sm:p-5' }">
    <h3 class="font-semibold text-lg">{{ section.title }}</h3>
    <p v-if="section.description" class="text-sm text-muted">
      {{ section.description }}
    </p>
    <UEmpty
      v-if="!section.rows.length"
      :title="section.empty || 'Nothing here yet'"
    />
    <div
      v-for="row in section.rows"
      :key="row.id"
      class="flex flex-wrap items-center gap-x-5 gap-y-3 py-4 border-b border-default last:border-0 last:pb-0"
    >
      <div
        v-if="activeEnvironment"
        class="flex flex-wrap items-center gap-2 min-w-0 grow"
      >
        <div class="me-2 min-w-0 wrap-anywhere">
          <p class="font-medium text-highlighted">
            {{ row.cells.Environment }}
          </p>
          <p class="text-xs text-muted">
            {{ row.cells.Application }} · {{ row.cells.Region }}
          </p>
        </div>
        <UBadge
          v-if="row.status"
          :color="row.tone || 'neutral'"
          variant="soft"
          >{{ row.status }}</UBadge
        >
        <UBadge
          v-if="row.id === activeEnvironment"
          color="neutral"
          variant="outline"
          >Current</UBadge
        >
      </div>
      <div
        v-else
        class="flex flex-wrap items-start gap-x-5 gap-y-2 min-w-0 basis-full"
      >
        <div
          v-for="[key, value] in summaryCells(row)"
          :key="key"
          class="min-w-0"
        >
          <p class="text-xs text-muted">{{ key }}</p>
          <p class="font-medium wrap-anywhere">{{ value }}</p>
        </div>
        <UBadge
          v-if="row.status"
          :color="row.tone || 'neutral'"
          variant="soft"
          >{{ row.status }}</UBadge
        >
      </div>
      <div v-if="row.details || row.links?.length" class="flex flex-wrap gap-2">
        <UButton
          v-for="link in directLinks(row)"
          :key="link.label"
          size="sm"
          variant="outline"
          @click="emit('follow', link)"
          >{{ link.label }}</UButton
        >
        <UButton
          v-if="row.details"
          size="sm"
          variant="outline"
          color="neutral"
          aria-haspopup="dialog"
          @click="inspect(row, $event.currentTarget)"
          >Details</UButton
        >
        <UDropdownMenu v-if="moreLinks(row).length" :items="moreLinks(row)">
          <UButton size="sm" variant="outline" color="neutral"
            >More options</UButton
          >
        </UDropdownMenu>
      </div>
    </div>
    <UModal
      :open="!!detail"
      title="Details"
      :content="opener.content"
      :description="section.title"
      @update:open="!$event && (detail = undefined)"
    >
      <template #body>
        <div v-if="detail?.details" class="min-w-0 space-y-4">
          <UBadge
            v-if="detail.status"
            :color="detail.tone || 'neutral'"
            variant="soft"
            >{{ detail.status }}</UBadge
          >
          <dl
            class="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 text-sm wrap-anywhere"
          >
            <template v-for="(value, key) in summary" :key="key">
              <dt class="text-muted">{{ key }}</dt>
              <dd>
                {{ value === "" || value == null ? "Not available" : value }}
              </dd>
            </template>
          </dl>
          <ResourceJson :key="detail.id" :value="detail.details" />
        </div>
      </template>
    </UModal>
  </UCard>
</template>
