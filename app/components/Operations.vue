<script setup lang="ts">
import { utcTime } from "~/utils/time.mjs";
import type { ConsoleState, Resource, ScaleChange } from "~~/shared/console";
const props = defineProps<{
  page: "jobs" | "services" | "storage" | "logs" | "settings" | "admin";
  state: ConsoleState;
  busy: boolean;
}>();
const emit = defineEmits<{ action: [input: ScaleChange]; refresh: [] }>();
const query = ref("");
const scaling = reactive({ minimum: 0, maximum: 1 });
const AllSeverities = "all";
const severity = ref(AllSeverities);
const selectedId = ref<string | null>(null);

const isCompute = (resource: Resource) =>
  ["Service", "Worker", "VM", "Job execution"].includes(resource.kind);
const hasFixedCapacity = (resource: Resource) =>
  /(^|[-_\/])(scheduler|reverb)($|[-_\/])/i.test(resource.id);

const apiResource = ref<Resource | null>(null);
const resources = computed(() =>
  props.state.resources.filter(
    (resource) => props.page === "jobs" ? resource.kind === "Job" : resource.kind !== "Job" && isCompute(resource) === (props.page === "services"),
  ),
);
const selected = computed(() =>
  resources.value.find((resource) => resource.id === selectedId.value),
);
const canScale = computed(() =>
  props.state.permissions.includes("compute.scale"),
);
const levels = computed(() =>
  [...new Set(props.state.logs.map((log) => log.severity))].sort(),
);
const logs = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return props.state.logs.filter(
    (log) =>
      (severity.value === AllSeverities || log.severity === severity.value) &&
      [log.time, log.service, log.severity, log.message].some((field) =>
        String(field).toLowerCase().includes(needle),
      ),
  );
});

watch(
  () => props.page,
  () => {
    selectedId.value = null;
    query.value = "";
    severity.value = AllSeverities;
  },
);
watch(
  () => props.state.logs,
  () => {
    if (
      severity.value !== AllSeverities &&
      !levels.value.includes(severity.value)
    )
      severity.value = AllSeverities;
  },
);

const resourceColumns = computed(() => [
  { accessorKey: "id", header: "Resource" },
  { accessorKey: "kind", header: "Kind" },
  {
    accessorKey: "detail",
    header: "Details",
    meta: { class: { td: "row-wide" } },
  },
  ...(props.page === "services"
    ? [{ id: "state", header: "State" }, { id: "instances", header: "Instances" }]
    : []),
  ...((props.page === "services" && canScale.value) || (props.page === "storage" && props.state.permissions.includes("secrets.edit"))
    ? [{ id: "actions", header: "Actions" }]
    : []),
]);
const logColumns = [
  { accessorKey: "time", header: "Time", meta: { class: { td: "row-wide" } } },
  { accessorKey: "service", header: "Service" },
  { accessorKey: "severity", header: "Severity" },
  {
    accessorKey: "message",
    header: "Message",
    meta: { class: { td: "row-wide" } },
  },
];
const severityOptions = computed(() => [
  { label: "All severities", value: AllSeverities },
  ...levels.value.map((level) => ({ label: level, value: level })),
]);

const scalingError = computed(() => {
  if (!selected.value) return "";
  if (!Number.isInteger(scaling.minimum) || !Number.isInteger(scaling.maximum))
    return "Enter whole numbers for both limits.";
  if (scaling.minimum < 0 || scaling.maximum < 1)
    return "The minimum must be at least 0 and the maximum at least 1.";
  if (scaling.maximum > 10)
    return "The simulation caps workloads at 10 instances.";
  if (scaling.minimum > scaling.maximum)
    return "The minimum cannot exceed the maximum.";
  if (
    selected.value.kind === "Worker" &&
    (scaling.minimum !== scaling.maximum || scaling.minimum < 1)
  )
    return "Workers require matching limits of at least 1 instance.";
  return "";
});

function editScaling(resource: Resource) {
  if (
    resource.min === undefined ||
    resource.max === undefined ||
    !canScale.value ||
    props.busy ||
    hasFixedCapacity(resource)
  )
    return;
  selectedId.value = selectedId.value === resource.id ? null : resource.id;
  scaling.minimum = resource.min;
  scaling.maximum = resource.max;
}

function submitScaling() {
  const resource = selected.value;
  if (
    props.busy ||
    !resource ||
    !canScale.value ||
    hasFixedCapacity(resource) ||
    scalingError.value
  )
    return;
  emit("action", {
    action: "compute.scale",
    resource: resource.id,
    min: scaling.minimum,
    max: scaling.maximum,
  });
}
watch(
  () => props.state.version,
  () => {
    selectedId.value = null;
  },
);
</script>

<template>
  <UModal
    :open="!!apiResource"
    :title="apiResource ? apiResource.id + ' · API response' : 'API response'"
    :description="apiResource?.path ? 'GET ' + apiResource.path : undefined"
    :ui="{ content: 'sm:max-w-3xl', description: 'font-mono text-xs wrap-anywhere' }"
    @update:open="(open) => !open && (apiResource = null)"
  >
    <template #body>
      <JsonResponse
        v-if="apiResource"
        :value="apiResource.raw"
        copy
        class="api-response"
      />
    </template>
  </UModal>
  <UCard variant="subtle" v-if="page === 'services' || page === 'jobs' || page === 'storage'">
    <h2 class="text-base font-semibold mb-3">
      {{
        page === "services" ? "Compute inventory" : page === "jobs" ? "Job definitions" : "Data and network inventory"
      }}
    </h2>
    <UButton v-if="page === 'services' || page === 'jobs'" class="mb-3" variant="outline" external :to="page === 'services' ? '#sandbox/compute' : '#sandbox/jobs'">Explore by environment in sandbox</UButton>
    <UEmpty
      v-if="!resources.length"
      variant="naked"
      description="No resources in this environment."
    />
    <UTable
      class="iris-table resources"
      v-else
      :data="resources"
      :columns="resourceColumns"
      :get-row-id="(row) => row.id"
    >
      <template #id-cell="{ row }">
        <span class="font-semibold">{{ row.original.id }}</span>
      </template>
      <template #detail-cell="{ row: { original: resource } }">
        <div class="flex flex-wrap items-start gap-2 whitespace-normal">
          <div class="min-w-20 grow basis-0 wrap-anywhere">
            <span>{{
              resource.detail
            }}</span>
            <small
              v-if="page === 'services' && (resource.cpu || resource.memory)"
              class="block text-muted"
            >
              {{ [resource.cpu, resource.memory].filter(Boolean).join(" · ") }}
            </small>
          </div>
          <UButton
            v-if="resource.raw"
            icon="i-heroicons-code-bracket"
            color="neutral"
            variant="ghost"
            aria-label="API response"
            :title="'API response for ' + resource.id"
            class="shrink-0 ms-auto"
            @click="apiResource = resource"
          />
        </div>
      </template>
      <template #state-cell="{ row: { original: resource } }">
        {{ resource.health?.status === "Healthy" ? "Running" : resource.health?.status ?? "Unknown" }}
      </template>
      <template #instances-cell="{ row: { original: resource } }">
        <span class="narrow-label" aria-hidden="true">Instances</span>
        <span class="text-nowrap">
          {{
            hasFixedCapacity(resource)
              ? "1 fixed"
              : resource.min === undefined ? "—" : resource.min + "–" + resource.max
          }}
        </span>
      </template>
      <template #actions-header><span class="sr-only">Actions</span></template>
      <template #actions-cell="{ row: { original: resource } }">
        <div class="text-right">
          <SecretEditor v-if="page === 'storage' && resource.kind === 'Secret'" :id="resource.id" :state="state" @refresh="emit('refresh')" />
          <UButton
            v-if="
              !hasFixedCapacity(resource) &&
              resource.min !== undefined &&
              resource.max !== undefined
            "
            color="primary"
            variant="outline"
            type="button"
            :disabled="busy"
            :aria-expanded="selectedId === resource.id"
            :aria-label="'Set scaling for ' + resource.id"
            @click="editScaling(resource)"
          >
            Set scaling
          </UButton>
        </div>
      </template>
    </UTable>
    <UForm
      :state="scaling"
      v-if="
        page === 'services' &&
        selected &&
        canScale &&
        !hasFixedCapacity(selected)
      "
      class="border-t border-default pt-4 mt-3"
      novalidate
      @submit="submitScaling"
    >
      <fieldset :disabled="busy">
        <legend class="text-sm font-semibold">
          Set scaling for {{ selected.id }}
        </legend>
        <div class="flex flex-wrap items-end gap-3">
          <UFormField
            label="Minimum instances"
            name="minimum"
            required
            :error="scalingError"
            :ui="{ error: 'sr-only' }"
          >
            <UInput
              v-model="scaling.minimum"
              type="number"
              class="block mt-1"
              min="0"
              step="1"
              required
              aria-describedby="scaling-help"
            />
          </UFormField>
          <UFormField
            label="Maximum instances"
            name="maximum"
            required
            :error="scalingError"
            :ui="{ error: 'sr-only' }"
          >
            <UInput
              v-model="scaling.maximum"
              type="number"
              class="block mt-1"
              min="1"
              step="1"
              required
              aria-describedby="scaling-help"
            />
          </UFormField>
          <UButton
            color="primary"
            variant="solid"
            type="submit"
            :disabled="Boolean(scalingError)"
          >
            Review scaling
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            type="button"
            @click="selectedId = null"
          >
            Cancel
          </UButton>
        </div>
        <p
          id="scaling-help"
          class="text-sm mt-2 mb-0"
          :class="scalingError ? 'text-error' : 'text-muted'"
          aria-live="polite"
        >
          {{
            scalingError ||
            (selected.kind === "Worker"
              ? "Workers use a fixed instance count."
              : "Set the range the service can scale within.")
          }}
        </p>
      </fieldset>
    </UForm></UCard
  >

  <UCard variant="subtle" v-else-if="page === 'logs'">
    <div class="flex items-end justify-between flex-wrap gap-3 mb-3">
      <h2 class="text-base font-semibold mb-0">Recent log entries</h2>
      <div class="flex flex-wrap gap-3">
        <UFormField label="Severity">
          <USelect v-model="severity" :items="severityOptions" />
        </UFormField>
        <UFormField label="Search">
          <UInput
            v-model="query"
            type="search"
            placeholder="Search log entries"
          />
        </UFormField>
      </div>
    </div>
    <UTable
      class="iris-table log-entries"
      v-if="logs.length"
      :data="logs"
      :columns="logColumns"
    >
      <template #time-cell="{ row }">
        <span class="font-mono text-nowrap">{{
          utcTime(row.original.time, { seconds: true })
        }}</span>
      </template>
      <template #severity-cell="{ row }">
        <UBadge
          variant="subtle"
          :color="
            row.original.severity === 'ERROR'
              ? 'error'
              : row.original.severity === 'WARNING'
                ? 'warning'
                : 'neutral'
          "
          :label="row.original.severity"
        />
      </template>
      <template #message-cell="{ row }">
        <span class="whitespace-normal wrap-anywhere">{{
          row.original.message
        }}</span>
      </template>
    </UTable>
    <UEmpty
      v-else
      variant="naked"
      role="status"
      :description="
        state.logs.length
          ? 'No matching log entries.'
          : 'No log entries are available.'
      "
    >
      <template v-if="severity !== AllSeverities || query" #actions>
        <UButton
          color="primary"
          variant="outline"
          @click="
            severity = AllSeverities;
            query = '';
          "
        >
          Clear filters
        </UButton>
      </template>
    </UEmpty></UCard
  >

  <UPageCard
    v-else-if="page === 'admin'"
    variant="subtle"
    :as="{ title: 'h2' }"
  >
    <template #title
      ><UIcon name="i-heroicons-cloud" class="size-4" />Project settings</template
    >
    <div class="max-w-2xl space-y-6">
      <dl class="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
        <dt class="text-muted">Project</dt>
        <dd><code>notarydash</code></dd>
        <dt class="text-muted">Region</dt>
        <dd><code>us-west1</code></dd>
        <dt class="text-muted">Access</dt>
        <dd>Local simulation</dd>
      </dl>
      <UFormField
        label="Environment workload groups"
        description="Edit per-environment compute groups in the sandbox."
        orientation="horizontal"
        class="max-sm:flex-col sm:items-center"
      >
        <UButton to="#sandbox/compute-settings" external variant="outline"
          >Open in sandbox</UButton
        >
      </UFormField>
    </div>
  </UPageCard>
</template>

<style scoped>
.api-response :deep(.json-response) {
  max-height: 65vh;
  overflow: auto;
}
fieldset :deep(input[type="number"]) {
  max-width: 12rem;
}
</style>
