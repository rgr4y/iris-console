<script setup lang="ts">
import { computed, ref, watch } from "vue";

const props = defineProps<{
  state: {
    requests: Record<number, number[]>;
    resources: { id: string; min?: number }[];
  };
}>();
const range = ref(1);
const metric = ref(0);
const focus = ref(30);
const { motion } = useMotionPreference();
const ranges = [
  { label: "Last hour", value: 1 },
  { label: "Last 6 hours", value: 6 },
];
const metrics = computed(() => [
  {
    title: "Requests",
    value: props.state.requests[range.value]?.at(-1),
    unit: "req/min",
  },
  { title: "P95 latency", value: 182, unit: "ms" },
  { title: "Error rate", value: 0.08, unit: "%" },
  {
    title: "Instances",
    value: props.state.resources.find((row) => row.id === "notarydash-web")
      ?.min,
    unit: "minimum",
  },
]);
const series = computed(() => {
  if (metric.value === 0) {
    const counts = props.state.requests[range.value] ?? [];
    return counts.length ? [counts[0]!, ...counts] : [];
  }
  const value = metrics.value[metric.value]?.value;
  if (value === undefined) return [];
  return Array.from({ length: 31 }, (_, index) =>
    metric.value === 3 || index === 30
      ? value
      : Number(
          (value * (1 + Math.sin(index * range.value) * 0.22)).toFixed(
            metric.value === 2 ? 2 : 0,
          ),
        ),
  );
});
const time = (index: number) => {
  const minutes = 14 * 60 - range.value * 60 + index * range.value * 2;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};
const chartData = computed(() =>
  series.value.map((value, index) => ({ time: time(index), value })),
);
watch([range, metric, series], () => {
  focus.value = Math.max(0, series.value.length - 1);
});
</script>

<template>
  <UCard variant="subtle">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="font-semibold">Service health</h2>
        <p class="text-xs text-muted">Simulated monitoring data · UTC</p>
      </div>
      <USelect v-model="range" :items="ranges" aria-label="Time range" />
    </div>
    <div class="grid grid-cols-2 gap-2 my-5 md:grid-cols-4">
      <UButton
        v-for="(item, index) in metrics"
        :key="item.title"
        :color="metric === index ? 'primary' : 'neutral'"
        variant="subtle"
        class="block p-3 text-left"
        :aria-pressed="metric === index"
        @click="metric = index"
      >
        <span class="block text-xs">{{ item.title }}</span>
        <strong class="block text-xl"
          >{{ item.value ?? "—" }}
          <small class="text-xs font-normal">{{ item.unit }}</small></strong
        >
      </UButton>
    </div>
    <template v-if="series.length">
      <p class="text-sm font-medium" aria-live="polite">
        {{ time(focus) }} UTC · {{ series[focus] }} {{ metrics[metric]?.unit }}
      </p>
      <UChart
        type="area"
        :data="chartData"
        index="time"
        :categories="[
          {
            key: 'value',
            label: metrics[metric]?.title,
            color: 'var(--ui-primary)',
          },
        ]"
        :height="200"
        :legend="false"
        :transition="motion !== 'reduce'"
        :aria-label="`${metrics[metric]?.title} over time`"
      />
      <div class="mt-2 px-1">
        <USlider
          v-model="focus"
          :min="0"
          :max="series.length - 1"
          :step="1"
          color="neutral"
          :aria-label="`${metrics[metric]?.title} time`"
          :aria-valuetext="`${time(focus)} UTC, ${series[focus]} ${metrics[metric]?.unit}`"
        />
        <div class="mt-2 flex justify-between text-xs text-muted">
          <span>{{ time(0) }}</span><span>{{ time(series.length - 1) }}</span>
        </div>
      </div>
    </template>
    <UEmpty
      v-else
      variant="naked"
      description="No data available for this metric."
    />
  </UCard>
</template>
