<script setup lang="ts">
import { createReusableTemplate } from "@vueuse/core";
import type { Outcome } from "~~/shared/lab";

const props = defineProps<{ outcome: Outcome }>();
const { motion } = useMotionPreference();
const [DefineSeries, MetricSeries] = createReusableTemplate<{
  height: number;
}>();
const facts = computed(() => props.outcome.facts);
const samples = computed(() =>
  props.outcome.sections?.find((section) => section.title === "Samples"),
);
const rows = computed(() => samples.value?.rows.map((row) => row.cells) ?? []);
const series = computed(() => {
  if (facts.value?.Source !== "Ready" || props.outcome.status !== "inspected")
    return [];
  // A missing value or idle label is not a measured zero.
  const points = [];
  for (const { Sample, CPU, Memory } of rows.value) {
    if (
      !Sample ||
      !CPU ||
      !Memory ||
      ![CPU, Memory].every((value) =>
        /^(?:100|\d{1,2})(?:\.\d+)?%$/.test(value),
      )
    )
      return [];
    points.push({
      sample: Sample,
      cpu: parseFloat(CPU),
      memory: parseFloat(Memory),
    });
  }
  return points;
});
const context = computed(() =>
  [facts.value?.Project, facts.value?.Region, facts.value?.Environment]
    .filter(Boolean)
    .join(" · "),
);
const description = computed(() =>
  [context.value, facts.value?.Workload, facts.value?.Window]
    .filter(Boolean)
    .join(" · "),
);
</script>

<template>
  <DefineSeries v-slot="{ height }">
    <div class="min-w-0 space-y-3">
      <UChart
        v-if="series.length"
        type="line"
        points
        :height="height"
        :data="series"
        index="sample"
        :categories="[
          { key: 'cpu', label: 'CPU', color: 'var(--ui-primary)' },
          { key: 'memory', label: 'Memory', color: 'var(--ui-info)' },
        ]"
        :format="(value) => value + '%'"
        :transition="motion !== 'reduce'"
        aria-label="CPU and memory utilization by sample"
        :aria-description="description"
      />
      <UTable
        v-if="rows.length"
        :data="rows"
        aria-label="Utilization samples"
        :ui="{ th: 'px-2 py-2', td: 'px-2 py-2 tabular-nums' }"
      />
      <UEmpty
        v-else
        variant="naked"
        title="No utilization samples"
        :description="
          facts?.Source === 'Ready'
            ? 'No samples were recorded for this workload and time window.'
            : samples?.empty
        "
      />
    </div>
  </DefineSeries>
  <div class="min-w-0 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <UBadge color="neutral" variant="subtle">{{ facts?.Window }}</UBadge>
      <UModal
        v-if="series.length"
        title="Resource metrics"
        :description="context"
        :ui="{ content: 'sm:max-w-5xl', description: 'pr-10' }"
      >
        <UButton
          variant="outline"
          size="sm"
          icon="i-heroicons-arrow-up-right"
          label="Expand chart"
        />
        <template #body>
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p class="min-w-0 break-all font-mono text-xs text-muted">
              {{ facts?.Workload }}
            </p>
            <UBadge color="neutral" variant="subtle">{{
              facts?.Window
            }}</UBadge>
          </div>
          <MetricSeries :height="340" />
        </template>
      </UModal>
    </div>
    <div class="space-y-1 text-sm">
      <p class="font-medium">{{ context }}</p>
      <p class="break-all font-mono text-xs text-muted">
        {{ facts?.Workload }}
      </p>
      <p class="text-xs text-muted">
        {{ facts?.["Metrics source"] }} · {{ facts?.Source }}
      </p>
    </div>
    <MetricSeries :height="185" />
  </div>
</template>
