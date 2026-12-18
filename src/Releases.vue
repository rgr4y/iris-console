<script setup>
import { computed, ref, watch } from "vue";

const props = defineProps({
  state: { type: Object, required: true },
  busy: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
});
const emit = defineEmits(["action"]);
const comparisonId = ref("");
const dialog = ref(null);
const requested = ref(null);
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
const requestedRevision = computed(() =>
  props.state.revisions.find(
    (revision) =>
      revision.id === requested.value?.resource && !revision.serving,
  ),
);
const confirmAvailable = computed(() =>
  requested.value?.action === "releases.rollback"
    ? canRollback.value && Boolean(requestedRevision.value)
    : requested.value?.action === "jobs.run" && canRunJob.value,
);

watch(comparison, (revision) => {
  if (!revision) comparisonId.value = "";
});

function review(action, resource) {
  if (props.busy) return;
  requested.value = { action, resource };
  dialog.value.showModal();
}
function confirm() {
  if (props.busy || !confirmAvailable.value) return;
  emit("action", requested.value);
  dialog.value.close();
}
function closeReview() {
  requested.value = null;
}
</script>

<template>
  <section class="card p-3 p-md-4">
    <div
      class="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-3"
    >
      <h2 class="mb-0">
        {{ compact ? "Recent releases" : "Release history" }}
      </h2>
      <button
        v-if="!compact && canRunJob"
        class="btn btn-outline-primary"
        type="button"
        :disabled="busy"
        @click="review('jobs.run', 'notarydash-migrate')"
      >
        Run migration
      </button>
    </div>
    <p v-if="!visible.length" class="text-body-secondary mb-0">
      No revisions are available.
    </p>
    <div v-else class="table-responsive">
      <table class="table align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">Release</th>
            <th scope="col">Status</th>
            <th scope="col">Published</th>
            <th v-if="!compact" scope="col">
              <span class="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="revision in visible" :key="revision.id">
            <th scope="row">
              <span>{{ revision.title }}</span>
              <small class="d-block mt-1"
                ><code>{{ revision.id }}</code
                ><span v-if="revision.commit" class="text-body-secondary">
                  · {{ revision.commit }}</span
                ></small
              >
            </th>
            <td class="text-nowrap">
              <span
                v-if="revision.serving"
                class="text-success-emphasis fw-semibold"
                ><i class="bi bi-circle-fill status-dot" aria-hidden="true"></i>
                Serving</span
              >
              <span v-else class="text-body-secondary">Inactive</span>
            </td>
            <td class="text-nowrap text-body-secondary">{{ revision.time }}</td>
            <td v-if="!compact" class="text-end">
              <div
                v-if="!revision.serving"
                class="d-flex justify-content-end flex-wrap gap-2"
              >
                <button
                  v-if="serving"
                  type="button"
                  class="btn btn-outline-secondary"
                  :aria-label="'Compare ' + revision.id"
                  :aria-expanded="comparisonId === revision.id"
                  @click="
                    comparisonId =
                      comparisonId === revision.id ? '' : revision.id
                  "
                >
                  Compare
                </button>
                <button
                  v-if="canRollback"
                  type="button"
                  class="btn btn-outline-primary"
                  :disabled="busy"
                  :aria-label="'Review rollback to ' + revision.id"
                  @click="review('releases.rollback', revision.id)"
                >
                  Rollback
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <section
      v-if="!compact && comparison && serving"
      class="mt-3 pt-3 border-top"
      aria-label="Revision comparison"
    >
      <h3 class="h6">Revision comparison</h3>
      <div class="row g-3">
        <div
          v-for="entry in [serving, comparison]"
          :key="entry.id"
          class="col-12 col-md-6"
        >
          <div class="rounded-3 border p-3 h-100">
            <p class="small text-body-secondary mb-1">
              {{ entry.serving ? "Currently serving" : "Selected revision" }}
            </p>
            <div class="fw-semibold">{{ entry.title }}</div>
            <code class="d-block">{{ entry.id }}</code>
            <dl class="small mt-2 mb-0">
              <dt>Commit</dt>
              <dd>{{ entry.commit || "Unavailable" }}</dd>
              <dt>Published</dt>
              <dd class="mb-0">{{ entry.time }}</dd>
            </dl>
          </div>
        </div>
      </div>
    </section>
  </section>

  <section v-if="!compact" class="card p-3 p-md-4 mt-3">
    <h2 class="mb-3">Builds</h2>
    <p v-if="!state.builds.length" class="text-body-secondary mb-0">
      No builds are available.
    </p>
    <div v-else class="table-responsive">
      <table class="table align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">Build</th>
            <th scope="col">Status</th>
            <th scope="col">Created</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="build in state.builds" :key="build.id">
            <th scope="row">
              <code>{{ build.id }}</code>
            </th>
            <td>{{ build.status }}</td>
            <td>{{ build.createTime }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <dialog ref="dialog" class="release-dialog shadow" @close="closeReview">
    <h2 class="h5">
      {{
        requested?.action === "releases.rollback"
          ? "Review rollback"
          : "Review migration run"
      }}
    </h2>
    <p class="small text-body-secondary">Production · simulation</p>
    <p v-if="requested?.action === 'releases.rollback'">
      Move simulated traffic to the revision below.
    </p>
    <p v-else>Request a simulated run of the migration job below.</p>
    <code class="d-block text-break mb-3">{{ requested?.resource }}</code>
    <p v-if="!confirmAvailable" class="small text-danger" role="status">
      This action is no longer available.
    </p>
    <div class="d-flex flex-wrap justify-content-end gap-2">
      <button
        type="button"
        class="btn btn-outline-secondary"
        autofocus
        @click="dialog.close()"
      >
        Cancel
      </button>
      <button
        type="button"
        class="btn btn-primary"
        :disabled="busy || !confirmAvailable"
        @click="confirm"
      >
        {{
          requested?.action === "releases.rollback"
            ? "Confirm rollback"
            : "Confirm migration run"
        }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
thead th {
  color: var(--bs-secondary-color);
  font-size: 0.75rem;
}
th,
td {
  padding: 0.75rem;
}
.status-dot {
  font-size: 0.5rem;
  vertical-align: 0.12em;
}
.btn {
  min-height: 44px;
}
.release-dialog {
  width: min(90vw, 520px);
  padding: 1.5rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 16px;
  color: var(--bs-body-color);
}
.release-dialog::backdrop {
  background: rgb(32 32 57 / 50%);
}
</style>
