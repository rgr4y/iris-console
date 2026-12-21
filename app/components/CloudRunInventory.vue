<script setup lang="ts">
import { useIntervalFn, useNow } from "@vueuse/core";
import { age, localTime } from "~/utils/time.mjs";
type Item = {
  name: string;
  status: string;
  revision?: string;
  instances?: number | null;
  sampledAt?: string | null;
  details?: Record<string, string | number>;
  json?: unknown;
};
type Region = {
  region: string;
  services?: Item[];
  workers?: Item[];
  builds?: Item[];
  error?: string;
  workerError?: string;
  buildError?: string;
  metricsUnavailable?: boolean;
};
type Inventory = {
  configured: boolean;
  project?: string;
  checkedAt?: string;
  regions?: Region[];
  cached?: boolean;
};
const groups = [
  {
    kind: "services",
    title: "Cloud Run",
    icon: "i-heroicons-server",
    failure: "error",
    empty: "No services in this region.",
  },
  {
    kind: "workers",
    title: "Worker Pools",
    icon: "i-heroicons-square-3-stack-3d",
    failure: "workerError",
    empty: "No worker pools in this region.",
  },
  {
    kind: "builds",
    title: "Cloud Build",
    icon: "i-heroicons-cube",
    failure: "buildError",
    empty: "No builds in this region.",
  },
] as const;
type Group = (typeof groups)[number];
const selected = shallowRef<{ item: Item; group: Group; region: string }>();
const open = ref(false);
const opener = useDialogOpener();
const emit = defineEmits<{ inspect: [] }>();
function inspect(
  item: Item,
  group: Group,
  region: string,
  target: EventTarget | null,
) {
  opener.remember(target);
  selected.value = { item, group, region };
  open.value = true;
  emit("inspect");
}
function tone(status: string) {
  if (/^(ready|success|succeeded)$/i.test(status)) return "success";
  if (/fail|error|timeout|expired/i.test(status)) return "error";
  if (/warning|pending|updating|working|queued/i.test(status)) return "warning";
  return "neutral";
}
function displayStatus(group: Group, item: Item) {
  return group.kind === "workers" &&
    item.details?.["Configured instances"] === 0 &&
    tone(item.status) !== "error"
    ? "Warning"
    : item.status;
}
// Lane card's second line: instances, configured size or build time.
function summary(group: Group, item: Item) {
  if (group.kind === "services" || item.instances != null) return count(item);
  const configured = item.details?.["Configured instances"];
  if (group.kind === "workers" && configured != null)
    return configured + " configured";
  if (group.kind === "builds" && item.details?.Created)
    return clock(String(item.details.Created));
  return "";
}
const now = useNow({ scheduler: (cb) => useIntervalFn(cb, 5000) });
function count(item: Item) {
  return item.instances == null
    ? "No recent count"
    : item.instances + " instance" + (item.instances === 1 ? "" : "s");
}
const data = shallowRef<Inventory>();
// The open drawer is part of the URL: #overview/<region>/<kind>/<name>.
const routeItem = useRouteItem();
watch([open, selected], () => {
  const current = selected.value;
  routeItem.value =
    open.value && current
      ? [current.region, current.group.kind, current.item.name].join("/")
      : "";
});
watch(
  [routeItem, () => data.value],
  () => {
    const [region, kind, ...name] = routeItem.value.split("/");
    const group = groups.find((entry) => entry.kind === kind);
    const item = data.value?.regions
      ?.find((entry) => entry.region === region)
      ?.[group?.kind ?? "services"]?.find((entry) => entry.name === name.join("/"));
    if (group && item && region) selected.value = { item, group, region };
    open.value = Boolean(group && item);
  },
  { immediate: true },
);
const busy = ref(false);
const error = ref("");
const clock = (timestamp: string) => localTime(timestamp);
const isTime = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value);
const controller = new AbortController();
// Cards new or changed since the data on screen fade in. Instance samples are
// re-read every time, so the sample time alone is not a change.
const changed = ref(new Set<string>());
let settled = false;
const items = (inventory?: Inventory) =>
  inventory?.regions?.flatMap((region) =>
    groups.flatMap((group) =>
      (region[group.kind] ?? []).map(({ sampledAt, ...item }) => ({
        key: [region.region, group.kind, item.name].join("/"),
        item,
      })),
    ),
  );
async function refresh() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";

  try {
    const response = await fetch("/api/cloud-run", {
      headers: { "X-Iris-Demo-Actor": "google" },
      cache: "no-store",
      signal: controller.signal,
      redirect: "error",
    });
    const result = await response.json();
    if (!response.ok) {
      data.value = undefined;
      error.value = result.error?.message || "Cloud Run unavailable";
      return;
    }
    changed.value = changedKeys(items(data.value), items(result) ?? [], (x) => x.key);
    data.value = result;
  } catch {
    data.value = undefined;
    error.value = "Cloud Run could not be reached.";
  } finally {
    settled = true;
    busy.value = false;
  }
}
onMounted(() => {
  readSnapshot<Inventory>("/api/cloud-run", {
    headers: { "X-Iris-Demo-Actor": "google" },
    signal: controller.signal,
    redirect: "error",
  }).then((snapshot) => {
    if (snapshot && !settled) data.value = snapshot;
  });
  refresh();
});
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <section class="mb-6 min-w-0" aria-label="Compute inventory">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="font-semibold text-highlighted">Compute</h2>
        <p v-if="data?.checkedAt" class="mt-1 text-sm text-muted">
          {{ data.project }} · Read only · Checked {{ clock(data.checkedAt) }} ·
          {{ age(data.checkedAt, now.getTime()) }}
          <span v-if="data.cached" role="status" class="inline-flex items-center gap-1"
            >·
            <UIcon name="i-heroicons-arrow-path" class="size-4 animate-spin" />
            Refreshing…</span
          >
        </p>
      </div>
      <UButton
        variant="outline"
        color="neutral"
        icon="i-heroicons-arrow-path"
        :loading="busy"
        @click="refresh"
        >Refresh inventory</UButton
      >
    </div>
    <UAlert v-if="error" color="warning" variant="subtle" :title="error" />
    <UAlert
      v-else-if="data?.configured === false"
      color="neutral"
      variant="subtle"
      title="Cloud Run isn’t connected"
      description="Configure the inventory reader to see your services."
    />
    <div
      v-else-if="busy && !data"
      class="canvas"
      role="status"
      aria-label="Checking inventory"
    >
      <div class="board">
        <USkeleton
          v-for="group in groups"
          :key="group.kind"
          class="h-40 rounded-xl"
        />
      </div>
    </div>
    <section
      v-for="region in data?.regions"
      :key="region.region"
      class="canvas"
      :aria-label="region.region"
    >
      <h3 class="flex items-center gap-2 region text-sm font-medium text-muted">
        <UIcon name="i-heroicons-globe-alt" class="size-4" />{{ region.region }}
      </h3>
      <div class="board">
        <section v-for="group in groups" :key="group.kind" class="lane tint">
          <h4
            class="flex justify-between items-center text-sm font-medium mb-3 px-1"
          >
            <span class="flex items-center gap-2">
              <UIcon :name="group.icon" class="size-4" />{{ group.title }}
            </span>
            <UBadge
              v-if="region[group.kind]"
              size="sm"
              color="neutral"
              variant="soft"
              >{{ region[group.kind]?.length
              }}{{ group.kind === "builds" ? " recent" : "" }}</UBadge
            >
          </h4>
          <UAlert
            v-if="region[group.failure] || !region[group.kind]"
            variant="subtle"
            color="warning"
            :title="region[group.failure] || 'Inventory unavailable'"
          />
          <p
            v-else-if="!region[group.kind]?.length"
            class="px-1 text-sm text-muted"
          >
            {{ group.empty }}
          </p>
          <template v-else>
            <UButton
              v-for="item in region[group.kind]"
              :key="item.name"
              variant="ghost"
              color="neutral"
              class="node p-0 font-normal"
              :class="{
                'iris-fresh': changed.has(
                  [region.region, group.kind, item.name].join('/'),
                ),
              }"
              aria-haspopup="dialog"
              :disabled="busy"
              @click="inspect(item, group, region.region, $event.currentTarget)"
            >
              <span class="node-heading"
                ><UIcon :name="group.icon" class="size-5 shrink-0" /><strong
                  class="min-w-0 font-medium text-highlighted wrap-anywhere"
                  >{{ item.name }}</strong
                >
                <UIcon
                  name="i-heroicons-chevron-right"
                  class="ms-auto size-4 text-muted shrink-0"
                />
              </span>
              <span class="node-state">
                <span class="inline-flex items-center gap-1.5 select-none">
                  <UChip
                    standalone
                    inset
                    size="sm"
                    :color="tone(displayStatus(group, item))"
                    aria-hidden="true"
                  /><span>{{ displayStatus(group, item) }}</span>
                </span>
                <span v-if="summary(group, item)" class="text-muted">{{
                  summary(group, item)
                }}</span>
              </span>
            </UButton>
          </template>
          <p
            v-if="group.kind === 'services' && region.metricsUnavailable"
            class="mt-3 px-1 text-xs text-warning"
          >
            Instance metrics unavailable
          </p>
        </section>
      </div>
    </section>
  </section>
  <USlideover
    v-model:open="open"
    :title="selected?.item.name"
    :description="
      [data?.project, selected?.region, selected?.group.title].join(' · ')
    "
    :content="opener.content"
    :ui="{ content: 'max-w-xl', title: 'wrap-anywhere' }"
  >
    <template #body>
      <div v-if="selected" class="space-y-5 text-sm">
        <UCard variant="subtle" :ui="{ body: 'space-y-4' }">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              :color="tone(displayStatus(selected.group, selected.item))"
              variant="subtle"
              size="lg"
              >{{ displayStatus(selected.group, selected.item) }}</UBadge
            >
            <span
              v-if="
                displayStatus(selected.group, selected.item) !==
                selected.item.status
              "
              class="text-muted"
              >Cloud Run reports
              <span class="text-highlighted">{{
                selected.item.status
              }}</span></span
            >
          </div>
          <UAlert
            v-if="
              displayStatus(selected.group, selected.item) !==
              selected.item.status
            "
            color="warning"
            variant="subtle"
            icon="i-heroicons-exclamation-triangle"
            title="No worker instances are configured"
            description="The pool is ready but runs nothing until its manual instance count is above 0."
          />
          <dl class="detail-list wrap-anywhere">
            <template v-if="selected.item.revision"
              ><dt>Ready revision</dt>
              <dd class="font-mono text-xs">
                {{ selected.item.revision }}
              </dd></template
            >
            <template
              v-if="
                selected.group.kind === 'services' ||
                selected.item.instances != null
              "
              ><dt>Instances</dt>
              <dd>{{ count(selected.item) }}</dd></template
            >
            <template v-if="selected.item.sampledAt"
              ><dt>Sampled</dt>
              <dd>{{ clock(selected.item.sampledAt) }}</dd></template
            >
            <template
              v-for="(value, label) in selected.item.details"
              :key="label"
              ><dt>{{ label }}</dt>
              <dd v-if="label === 'Secrets'" class="flex flex-wrap gap-1">
                <UBadge
                  v-for="name in String(value).split(', ')"
                  :key="name"
                  color="neutral"
                  variant="outline"
                  icon="i-heroicons-lock-closed"
                  class="font-mono"
                  >{{ name }}</UBadge
                >
              </dd>
              <dd v-else-if="isTime(value)">{{ clock(String(value)) }}</dd>
              <dd v-else-if="/^Image/.test(String(label))" class="font-mono text-xs">
                {{ value }}
              </dd>
              <dd v-else>{{ value }}</dd></template
            >
          </dl>
        </UCard>
        <p v-if="selected.group.kind === 'services'" class="text-xs text-muted">
          Counts include active and idle instances across revisions. Monitoring
          can lag by several minutes.
        </p>
        <ResourceJson
          v-if="selected.item.json"
          :key="selected.item.name"
          :value="selected.item.json"
          source="Selected provider fields · sensitive values omitted"
        />
      </div>
    </template>
  </USlideover>
</template>
<style scoped>
/* Labels small and muted, values in the highlight colour, a hairline between rows. */
.detail-list {
  display: grid;
  grid-template-columns: minmax(7rem, 2fr) minmax(0, 3fr);
}
.detail-list dt,
.detail-list dd {
  padding-block: 0.625rem;
  border-top: 1px solid var(--ui-border);
}
.detail-list dt:first-of-type,
.detail-list dd:first-of-type {
  border-top: 0;
}
.detail-list dt {
  padding-inline-end: 1rem;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--ui-text-muted);
  align-self: baseline;
}
.detail-list dd {
  color: var(--ui-text-highlighted);
}
/* Same canvas, lanes and cards as StackBoard (simulation Overview). */
.canvas {
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  background-image: radial-gradient(
    var(--ui-border-accented) 0.8px,
    transparent 0.9px
  );
  background-size: 16px 16px;
  container-type: inline-size;
}
.canvas + .canvas {
  margin-top: 1rem;
}
.region {
  padding: 16px 20px 0;
  margin-bottom: -8px;
}
.board {
  display: grid;
  grid-template-columns: repeat(3, minmax(280px, 1fr));
  gap: 24px;
  align-items: start;
  padding: 20px;
}
.lane {
  border-radius: 12px;
  padding: 14px;
}
.lane h4,
.node-heading > :first-child {
  color: var(--tint);
}
.node {
  display: block;
  width: 100%;
  background: white;
  border: 1px solid var(--ui-border-accented);
  border-radius: 9px;
  box-shadow: 0 1px 2px #00000008;
  text-align: left;
  overflow: hidden;
}
.dark .node {
  background: var(--ui-bg-muted);
}
.node:hover,
.node:focus-visible {
  border-color: var(--ui-primary);
}
.node + .node {
  margin-top: 14px;
}
.node-heading {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 14px 5px;
  white-space: normal;
  min-height: 44px;
}
.node-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 0.8125rem;
  padding: 0 14px 12px;
}
@container (max-width: 939px) {
  .region {
    padding: 12px 12px 0;
    margin-bottom: 0;
  }
  .board {
    grid-template-columns: 1fr;
    min-width: 0;
    padding: 12px;
    gap: 14px;
  }
  .lane {
    padding: 10px;
  }
  .node-heading {
    padding: 8px 10px 5px;
  }
  .node-state {
    padding: 0 10px 10px;
  }
}
</style>
