<script setup lang="ts">
import { localTime } from "~/utils/time.mjs";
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
    data.value = result;
  } catch {
    data.value = undefined;
    error.value = "Cloud Run could not be reached.";
  } finally {
    busy.value = false;
  }
}
onMounted(refresh);
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <section class="mb-6 min-w-0 space-y-4" aria-label="Compute inventory">
    <div class="flex items-center justify-between flex-wrap gap-3">
      <div>
        <h2 class="font-semibold text-lg text-highlighted">Compute</h2>
        <p v-if="data?.checkedAt" class="text-sm text-muted">
          {{ data.project }} · Read only · Checked {{ clock(data.checkedAt) }}
        </p>
      </div>
      <UButton
        variant="outline"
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
      class="grid gap-4 lg:grid-cols-3"
      role="status"
      aria-label="Checking inventory"
    >
      <USkeleton
        v-for="group in groups"
        :key="group.kind"
        class="h-40 rounded-lg"
      />
    </div>
    <section
      v-for="region in data?.regions"
      :key="region.region"
      class="inventory-grid rounded-xl border border-default p-2 sm:p-4"
    >
      <h3 class="mb-3 flex items-center gap-2 text-sm font-medium">
        <UIcon name="i-heroicons-globe-alt" />{{ region.region }}
      </h3>
      <div
        class="grid items-start gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]"
      >
        <UCard
          v-for="group in groups"
          :key="group.kind"
          class="min-w-0 bg-default"
          :ui="{ header: 'p-4 sm:p-4', body: 'p-2 sm:p-2' }"
        >
          <template #header>
            <div class="flex items-center gap-2">
              <UIcon :name="group.icon" class="text-primary size-5" />
              <h4 class="font-semibold text-highlighted">{{ group.title }}</h4>
              <UBadge
                v-if="region[group.kind]"
                class="ms-auto"
                color="neutral"
                variant="subtle"
                >{{ region[group.kind]?.length
                }}{{ group.kind === "builds" ? " recent" : "" }}</UBadge
              >
            </div>
          </template>
          <UAlert
            v-if="region[group.failure] || !region[group.kind]"
            variant="subtle"
            color="warning"
            :title="region[group.failure] || 'Inventory unavailable'"
          />
          <p
            v-else-if="!region[group.kind]?.length"
            class="text-sm p-3 text-muted"
          >
            {{ group.empty }}
          </p>
          <div v-else class="divide-y divide-default">
            <div v-for="item in region[group.kind]" :key="item.name">
              <UButton
                block
                :disabled="busy"
                variant="ghost"
                color="neutral"
                class="justify-start text-start gap-2 px-2 py-3 whitespace-normal"
                @click="
                  inspect(item, group, region.region, $event.currentTarget)
                "
              >
                <span class="min-w-0 grow">
                  <span class="block wrap-anywhere text-highlighted">{{
                    item.name
                  }}</span>
                  <span
                    v-if="group.kind === 'services' || item.instances != null"
                    class="mt-1 block text-muted font-normal text-xs"
                    >{{ count(item) }}</span
                  >
                  <span
                    v-else-if="
                      group.kind === 'workers' &&
                      item.details?.['Configured instances'] != null
                    "
                    class="mt-1 block text-muted font-normal text-xs"
                    >{{ item.details["Configured instances"] }} configured</span
                  >
                  <span
                    v-else-if="group.kind === 'builds' && item.details?.Created"
                    class="mt-1 block text-muted font-normal text-xs"
                    >{{ clock(String(item.details.Created)) }}</span
                  >
                </span>
                <UBadge
                  :color="tone(displayStatus(group, item))"
                  variant="subtle"
                  size="sm"
                  >{{ displayStatus(group, item) }}</UBadge
                >
                <UIcon
                  name="i-heroicons-chevron-right"
                  class="text-muted size-4 shrink-0"
                />
              </UButton>
            </div>
          </div>
          <p
            v-if="group.kind === 'services' && region.metricsUnavailable"
            class="text-xs p-2 text-warning"
          >
            Instance metrics unavailable
          </p>
        </UCard>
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
.inventory-grid {
  background-image: radial-gradient(
    var(--ui-border-accented) 0.8px,
    transparent 0.9px
  );
  background-size: 16px 16px;
}
</style>
