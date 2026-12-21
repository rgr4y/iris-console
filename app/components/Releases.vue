<script setup lang="ts">
import { utcTime } from "~/utils/time.mjs";
import type { ConsoleState, ReleaseChange } from "~~/shared/console";
const props = defineProps<{
  state: ConsoleState;
  busy: boolean;
  compact?: boolean;
}>();
const emit = defineEmits<{ action: [input: ReleaseChange] }>();
const comparisonId = ref("");
const serving = computed(() =>
  props.state.revisions.find((revision) => revision.serving),
);
const visible = computed(() =>
  props.compact ? props.state.revisions.slice(0, 4) : props.state.revisions,
);
const comparison = computed(() =>
  props.state.revisions.find(
    (revision) => revision.id === comparisonId.value && !revision.serving,
  ),
);
const canRollback = computed(() =>
  props.state.permissions.includes("releases.rollback"),
);
const canRunJob = computed(() => props.state.permissions.includes("jobs.run"));
const revisionColumns = computed(() => [
  {
    accessorKey: "title",
    header: "Release",
    meta: { class: { td: "row-wide" } },
  },
  { accessorKey: "serving", header: "Status" },
  { accessorKey: "time", header: "Published" },
  ...(!props.compact
    ? [
        {
          id: "actions",
          header: "Actions",
          meta: { class: { td: "row-wide release-actions" } },
        },
      ]
    : []),
]);
const buildColumns = [
  { accessorKey: "id", header: "Build", meta: { class: { td: "row-wide" } } },
  { accessorKey: "status", header: "Status" },
  { accessorKey: "createTime", header: "Created" },
];

watch(comparison, (revision) => {
  if (!revision) comparisonId.value = "";
});

function review(action: ReleaseChange["action"], resource: string) {
  if (!props.busy) emit("action", { action, resource });
}
</script>

<template>
  <UCard variant="subtle">
    <div class="flex items-center justify-between flex-wrap gap-2 mb-3">
      <h2 class="text-base font-semibold mb-0">
        {{ compact ? "Recent releases" : "Release history" }}
      </h2>
      <UButton
        color="primary"
        variant="outline"
        v-if="!compact && canRunJob"
        type="button"
        :disabled="busy"
        @click="review('jobs.run', 'notarydash-migrate')"
      >
        Run migration
      </UButton>
    </div>
    <UEmpty
      v-if="!visible.length"
      variant="naked"
      description="No revisions are available."
    />
    <UTable
      class="iris-table releases"
      v-else
      :data="visible"
      :columns="revisionColumns"
      :get-row-id="(row) => row.id"
    >
      <template #title-cell="{ row: { original: revision } }">
        <span>{{ revision.title }}</span>
        <small class="block mt-1"
          ><code>{{ revision.id }}</code
          ><span v-if="revision.commit" class="text-muted">
            · {{ revision.commit }}</span
          ></small
        >
      </template>
      <template #serving-cell="{ row: { original: revision } }">
        <UBadge
          variant="subtle"
          :color="revision.serving ? 'success' : 'neutral'"
          :icon="revision.serving ? 'i-heroicons-check-circle' : undefined"
          :label="revision.serving ? 'Serving' : 'Inactive'"
        />
      </template>
      <template #time-cell="{ row }">
        <span class="text-nowrap text-muted">{{ row.original.time }}</span>
      </template>
      <template #actions-header><span class="sr-only">Actions</span></template>
      <template #actions-cell="{ row: { original: revision } }">
        <div v-if="!revision.serving" class="flex justify-end flex-wrap gap-2">
          <UButton
            color="neutral"
            variant="outline"
            v-if="serving"
            type="button"
            :aria-label="'Compare ' + revision.id"
            :aria-expanded="comparisonId === revision.id"
            @click="
              comparisonId = comparisonId === revision.id ? '' : revision.id
            "
          >
            Compare
          </UButton>
          <UButton
            color="primary"
            variant="outline"
            v-if="canRollback"
            type="button"
            :disabled="busy"
            :aria-label="'Review rollback to ' + revision.id"
            @click="review('releases.rollback', revision.id)"
          >
            Rollback
          </UButton>
        </div>
      </template>
    </UTable>
    <section
      v-if="!compact && comparison && serving"
      class="mt-3 pt-3 border-t border-default"
      aria-label="Revision comparison"
    >
      <h3 class="text-sm font-semibold">Revision comparison</h3>
      <div class="grid gap-3 md:grid-cols-2">
        <UCard
          v-for="entry in [serving, comparison]"
          :key="entry.id"
          variant="outline"
          :ui="{ body: 'p-3 sm:p-3' }"
        >
          <p class="text-sm text-muted mb-1">
            {{ entry.serving ? "Currently serving" : "Selected revision" }}
          </p>
          <div class="font-semibold">{{ entry.title }}</div>
          <code class="block">{{ entry.id }}</code>
          <dl class="text-sm mt-2 mb-0">
            <dt>Commit</dt>
            <dd>{{ entry.commit || "Unavailable" }}</dd>
            <dt>Published</dt>
            <dd class="mb-0">{{ entry.time }}</dd>
          </dl>
        </UCard>
      </div>
    </section></UCard
  >

  <UCard variant="subtle" v-if="!compact && !state.google" class="mt-3">
    <h2 class="text-base font-semibold mb-3">Builds</h2>
    <UEmpty
      v-if="!state.builds.length"
      variant="naked"
      description="No builds are available."
    />
    <UTable
      class="iris-table releases"
      v-else
      :data="state.builds"
      :columns="buildColumns"
      :get-row-id="(row) => row.id"
    >
      <template #id-cell="{ row }">
        <code class="font-semibold">{{ row.original.id }}</code>
      </template>
      <template #createTime-cell="{ row }">
        <span class="text-nowrap text-muted">{{
          utcTime(row.original.createTime)
        }}</span>
      </template>
      <template #status-cell="{ row }">
        <UBadge
          variant="subtle"
          :color="row.original.status === 'SUCCESS' ? 'success' : 'neutral'"
          :label="row.original.status"
        />
      </template>
    </UTable>
  </UCard>
</template>
