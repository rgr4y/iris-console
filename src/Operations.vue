<script setup>
import { computed, ref, watch } from "vue";

const props = defineProps({
  page: { type: String, required: true },
  state: { type: Object, required: true },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(["action"]);
const query = ref("");
const severity = ref("");
const selectedId = ref(null);
const minimum = ref(0);
const maximum = ref(1);

const isCompute = (resource) => ["Service", "Worker"].includes(resource.kind);
const isScheduler = (resource) =>
  /(^|[-_\/])(scheduler|reverb)($|[-_\/])/i.test(resource.id);

const resources = computed(() =>
  props.state.resources.filter(
    (resource) => isCompute(resource) === (props.page === "services"),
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
      (!severity.value || log.severity === severity.value) &&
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
    severity.value = "";
  },
);
watch(
  () => props.state.logs,
  () => {
    if (severity.value && !levels.value.includes(severity.value))
      severity.value = "";
  },
);

const scalingError = computed(() => {
  if (!selected.value) return "";
  if (!Number.isInteger(minimum.value) || !Number.isInteger(maximum.value))
    return "Enter whole numbers for both limits.";
  if (minimum.value < 0 || maximum.value < 1)
    return "The minimum must be at least 0 and the maximum at least 1.";
  if (maximum.value > 10)
    return "The simulation caps workloads at 10 instances.";
  if (minimum.value > maximum.value)
    return "The minimum cannot exceed the maximum.";
  if (
    selected.value.kind === "Worker" &&
    (minimum.value !== maximum.value || minimum.value < 1)
  )
    return "Workers require matching limits of at least 1 instance.";
  return "";
});

function editScaling(resource) {
  selectedId.value = selectedId.value === resource.id ? null : resource.id;
  minimum.value = resource.min;
  maximum.value = resource.max;
}

function submitScaling() {
  const resource = selected.value;
  if (
    props.busy ||
    !resource ||
    !canScale.value ||
    isScheduler(resource) ||
    scalingError.value
  )
    return;
  emit("action", {
    action: "compute.scale",
    resource: resource.id,
    min: minimum.value,
    max: maximum.value,
  });
  selectedId.value = null;
}
</script>

<template>
  <section
    v-if="page === 'services' || page === 'storage'"
    class="card p-3 p-md-4"
  >
    <h2 class="mb-3">
      {{
        page === "services" ? "Compute inventory" : "Data and network inventory"
      }}
    </h2>
    <p v-if="!resources.length" class="text-body-secondary mb-0">
      No resources in this environment.
    </p>
    <div v-else class="table-responsive">
      <table class="table align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">Resource</th>
            <th scope="col">Kind</th>
            <th scope="col">Details</th>
            <th v-if="page === 'services'" scope="col">Instances</th>
            <th v-if="page === 'services' && canScale" scope="col">
              <span class="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="resource in resources" :key="resource.id">
            <th scope="row">{{ resource.id }}</th>
            <td>{{ resource.kind }}</td>
            <td>
              {{ resource.detail }}
              <details v-if="resource.raw" class="mt-1">
                <summary class="small text-primary">API response</summary>
                <small class="text-break">GET {{ resource.path }}</small>
                <pre
                  class="mt-2 p-2 rounded bg-light"
                  style="
                    max-width: min(380px, 65vw);
                    white-space: pre-wrap;
                    overflow-wrap: anywhere;
                  "
                  >{{ JSON.stringify(resource.raw, null, 2) }}</pre>
              </details>
              <small
                v-if="page === 'services' && (resource.cpu || resource.memory)"
                class="d-block text-body-secondary"
              >
                {{
                  [resource.cpu && resource.cpu, resource.memory]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </small>
            </td>
            <td v-if="page === 'services'" class="text-nowrap">
              {{
                isScheduler(resource)
                  ? "1 fixed"
                  : resource.min + "–" + resource.max
              }}
            </td>
            <td v-if="page === 'services' && canScale" class="text-end">
              <button
                v-if="!isScheduler(resource)"
                class="btn btn-outline-primary"
                type="button"
                :disabled="busy"
                :aria-expanded="selectedId === resource.id"
                :aria-label="'Set scaling for ' + resource.id"
                @click="editScaling(resource)"
              >
                Set scaling
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <form
      v-if="
        page === 'services' && selected && canScale && !isScheduler(selected)
      "
      class="border-top pt-4 mt-3"
      novalidate
      @submit.prevent="submitScaling"
    >
      <fieldset :disabled="busy">
        <legend class="h6">Set scaling for {{ selected.id }}</legend>
        <div class="d-flex flex-wrap align-items-end gap-3">
          <label
            >Minimum instances<input
              v-model.number="minimum"
              type="number"
              class="form-control mt-1"
              min="0"
              step="1"
              required
              aria-describedby="scaling-help"
              :aria-invalid="Boolean(scalingError)"
          /></label>
          <label
            >Maximum instances<input
              v-model.number="maximum"
              type="number"
              class="form-control mt-1"
              min="1"
              step="1"
              required
              aria-describedby="scaling-help"
              :aria-invalid="Boolean(scalingError)"
          /></label>
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="Boolean(scalingError)"
          >
            Review scaling
          </button>
          <button
            type="button"
            class="btn btn-outline-secondary"
            @click="selectedId = null"
          >
            Cancel
          </button>
        </div>
        <p
          id="scaling-help"
          class="small mt-2 mb-0"
          :class="scalingError ? 'text-danger' : 'text-body-secondary'"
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
    </form>
  </section>

  <section v-else-if="page === 'logs'" class="card p-3 p-md-4">
    <div
      class="d-flex align-items-end justify-content-between flex-wrap gap-3 mb-3"
    >
      <h2 class="mb-0">Recent log entries</h2>
      <div class="d-flex flex-wrap gap-3">
        <label
          >Severity<select v-model="severity" class="form-select mt-1">
            <option value="">All severities</option>
            <option v-for="level in levels" :key="level">{{ level }}</option>
          </select></label
        >
        <label
          >Search<input
            v-model="query"
            type="search"
            class="form-control mt-1"
            placeholder="Search log entries"
        /></label>
      </div>
    </div>
    <div v-if="logs.length" class="table-responsive">
      <table class="table align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Service</th>
            <th scope="col">Severity</th>
            <th scope="col">Message</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(log, index) in logs" :key="index">
            <td class="font-monospace text-nowrap">{{ log.time }}</td>
            <td>{{ log.service }}</td>
            <td>
              <span
                class="fw-semibold"
                :class="{
                  'text-danger': log.severity === 'ERROR',
                  'text-warning-emphasis': log.severity === 'WARNING',
                }"
                >{{ log.severity }}</span
              >
            </td>
            <td class="text-break">{{ log.message }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="text-body-secondary py-3" role="status">
      {{
        state.logs.length
          ? "No matching log entries."
          : "No log entries are available."
      }}
      <button
        v-if="severity || query"
        class="btn btn-outline-primary ms-2"
        @click="
          severity = '';
          query = '';
        "
      >
        Clear filters
      </button>
    </div>
  </section>

  <section v-else-if="page === 'settings'" class="card p-3 p-md-4">
    <h2 class="mb-3">Project settings</h2>
    <dl class="row mb-0">
      <dt class="col-sm-3">Project</dt>
      <dd class="col-sm-9"><code>notarydash</code></dd>
      <dt class="col-sm-3">Region</dt>
      <dd class="col-sm-9"><code>us-west1</code></dd>
      <dt class="col-sm-3">Access</dt>
      <dd class="col-sm-9 mb-0">Local simulation</dd>
    </dl>
  </section>
</template>

<style scoped>
thead th {
  font-size: 0.75rem;
  color: var(--bs-secondary-color);
}
th,
td {
  padding: 0.75rem;
}
.form-control,
.form-select,
.btn {
  min-height: 44px;
}
fieldset .form-control {
  max-width: 12rem;
}
</style>
