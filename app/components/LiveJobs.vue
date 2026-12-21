<script setup lang="ts">
import { age, freshness, localTime } from "~/utils/time.mjs";
import { useIntervalFn, useNow } from "@vueuse/core";
const labels = {
  "notarydash-migrate": [
    "Run migration",
    "Apply pending migrations. Changes prod schema.",
  ],
  "notarydash-artisan-up": [
    "Leave maintenance mode",
    "Bring the app out of maintenance.",
  ],
  "notarydash-artisan-down": [
    "Enter maintenance mode",
    "Put the app in maintenance. Users lose access.",
  ],
} as const;
type Job = keyof typeof labels;
type Run = {
  id: string;
  actor?: string;
  job: string;
  state: string;
  execution?: string | null;
  createdAt?: number;
  updatedAt?: number;
  hasOperation?: boolean | number;
};
type Latest = {
  execution: string;
  state: string;
  createdAt: string | null;
  completedAt: string | null;
};
type Snapshot = {
  enabled?: boolean;
  cached?: boolean;
  checkedAt?: number;
  jobs: { id: string; allowed: boolean; latest?: Latest | null }[];
  history: Run[];
};
const jobColumns = [
  { accessorKey: "id", header: "Job" },
  { id: "status", header: "Last execution" },
  { id: "when", header: "" },
  { id: "region", header: "Region" },
  { id: "actions", header: "" },
];
const jobIcon: Record<Job, string> = {
  "notarydash-migrate": "i-heroicons-circle-stack",
  "notarydash-artisan-up": "i-heroicons-arrow-up-circle",
  "notarydash-artisan-down": "i-heroicons-pause-circle",
};
const stateIcon = (state: string) =>
  state === "succeeded"
    ? "i-heroicons-check-circle-solid"
    : state === "failed"
      ? "i-heroicons-x-circle-solid"
      : state === "cancelled" || state === "unknown"
        ? "i-heroicons-exclamation-circle-solid"
        : "i-heroicons-arrow-path";
const POLL_MS = 7000;
const terminal = ["succeeded", "failed", "cancelled"];
const stateColor = (state: string) =>
  state === "succeeded"
    ? "success"
    : state === "failed"
      ? "error"
      : state === "cancelled" || state === "unknown"
        ? "warning"
        : "info";
// ponytail: console URL shape is Cloud Run's executions detail page; verify on first real run.
const consoleUrl = (execution?: string | null) =>
  execution
    ? "https://console.cloud.google.com/run/jobs/executions/details/us-west1/" +
      execution.split("/").pop() +
      "/tasks?project=notarydash"
    : undefined;
const now = useNow({ scheduler: (cb) => useIntervalFn(cb, 1000) });
const active = ref<string>(),
  polledAt = ref<number>();
const activeRun = computed(() =>
  data.value?.history.find((r) => r.id === active.value),
);
const jobInfo = (id: string) => data.value?.jobs.find((j) => j.id === id);
const data = ref<Snapshot>(),
  error = ref(""),
  busy = ref(false),
  open = ref(false);
const selected = ref<Job>(),
  token = ref(""),
  hidden = ref(true);
const controller = new AbortController();
let timer: ReturnType<typeof setTimeout> | undefined;
// Rows new or changed since the data on screen; a stored snapshot shows until
// the first live read settles, and only live data drives polling and Execute.
const changed = ref(new Set<string>());
let settled = false;
const items = (s?: Snapshot) =>
  s && [...s.jobs, ...s.history];
const freshRow = {
  class: {
    tr: (row: { original: { id: string } }) =>
      changed.value.has(row.original.id) ? "iris-fresh" : "",
  },
};
async function request<T>(suffix = "", body?: object): Promise<T> {
  const r = await fetch("/api/live-jobs" + suffix, {
    signal: controller.signal,
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: body
      ? { "Content-Type": "application/json", "X-Iris-Job-Action": "explicit" }
      : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok)
    throw Object.assign(new Error("Job request failed (" + r.status + ")."), {
      status: r.status,
    });
  return r.json();
}
async function refresh() {
  try {
    const next = await request<Snapshot>();
    changed.value = changedKeys(items(data.value), items(next)!, (x) => x.id);
    data.value = next;
    hidden.value = data.value.enabled === false;
    // After a reload, keep following the newest run that is still in flight.
    active.value ??= data.value.history.find(needsStatus)?.id;
  } catch (e) {
    if (controller.signal.aborted) return;
    hidden.value = (e as { status?: number }).status === 404;
    data.value = undefined;
    if (!hidden.value) error.value = "Unable to load live jobs.";
  } finally {
    settled = true;
  }
}
async function review(job: Job) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const r = await request<{ token: string }>("/review", { job });
    if (!r.token) throw Error();
    selected.value = job;
    token.value = r.token;
    open.value = true;
  } catch {
    error.value = "Review unavailable. Refresh and check your access.";
  } finally {
    busy.value = false;
  }
}
async function execute() {
  if (!open.value || !token.value || busy.value) return;
  busy.value = true;
  const value = token.value;
  token.value = "";
  open.value = false;
  try {
    const run = await request<Run>("/execute", { token: value });
    active.value = run.id;
  } catch {
    error.value =
      "Could not confirm submission. Check the audit history before trying again.";
  } finally {
    await refresh();
    busy.value = false;
  }
}
let polling = false;
function needsStatus(run: Run) {
  return (
    ["pending", "submitted", "running"].includes(run.state) ||
    (run.state === "unknown" && Boolean(run.hasOperation))
  );
}
function schedule() {
  clearTimeout(timer);
  if (
    !polling &&
    !controller.signal.aborted &&
    !data.value?.cached &&
    data.value?.history.some(needsStatus)
  )
    timer = setTimeout(() => poll(false), POLL_MS);
}
async function poll(manual: boolean) {
  if (polling) return;
  polling = true;
  let finished = false;
  try {
    if (manual) await refresh();
    for (const run of data.value?.history ?? []) {
      if (!needsStatus(run) && !(manual && run.state === "unknown")) continue;
      try {
        const updated = await request<Run>("/status", { id: run.id });
        finished ||= !terminal.includes(run.state) && terminal.includes(updated.state);
        Object.assign(run, updated);
        polledAt.value = Date.now();
      } catch {
        if (!controller.signal.aborted)
          error.value = "Execution status unavailable. Refresh to check again.";
      }
    }
    // A finished run changes the job's last execution, which comes from Cloud Run.
    if (finished) await refresh();
  } finally {
    polling = false;
    schedule();
  }
}
onMounted(() => {
  readSnapshot<Snapshot>("/api/live-jobs", { signal: controller.signal }).then(
    (snapshot) => {
      if (!snapshot || settled) return;
      data.value = snapshot;
      hidden.value = snapshot.enabled === false;
    },
  );
  refresh();
});
watch(data, schedule);
onBeforeUnmount(() => {
  controller.abort();
  clearTimeout(timer);
});
</script>
<template>
  <UCard v-if="!hidden">
    <div class="flex flex-wrap justify-between items-center gap-3">
      <h2 class="text-xl font-semibold">Production jobs</h2>
      <div class="flex items-center gap-2 text-sm text-muted">
        <span v-if="data?.checkedAt"
          >Checked {{ localTime(data.checkedAt, { seconds: true, year: false }) }}
          · {{ age(data.checkedAt, now.getTime()) }}</span
        >
        <span v-if="data?.cached" role="status" class="flex items-center gap-1"
          ><UIcon name="i-heroicons-arrow-path" class="size-4 animate-spin" />
          Refreshing…</span
        >
        <UBadge color="warning">Live · notarydash · us-west1</UBadge>
      </div>
    </div>
    <UAlert v-if="error" color="warning" :title="error" class="my-3" />
    <UTable
      class="iris-table jobs-table my-4"
      :data="Object.keys(labels).map((id) => ({ id: id as Job }))"
      :columns="jobColumns"
      :get-row-id="(row) => row.id"
      :meta="freshRow"
    >
      <template #id-cell="{ row: { original: { id } } }">
        <div class="flex items-center gap-3">
          <span
            class="grid place-items-center size-9 shrink-0 rounded-lg bg-elevated ring ring-default"
          >
            <UIcon :name="jobIcon[id]" class="size-5 text-muted" />
          </span>
          <div class="min-w-0">
            <p class="font-medium text-highlighted">{{ id }}</p>
            <p class="text-sm text-muted whitespace-normal">
              {{ labels[id][0] }} · {{ labels[id][1] }}
            </p>
            <p
              v-if="data && jobInfo(id)?.allowed !== true"
              class="text-xs text-error"
            >
              No run access for this job.
            </p>
          </div>
        </div>
      </template>
      <template #status-cell="{ row: { original: { id } } }">
        <div :data-testid="'last-' + id" class="text-sm">
          <template v-if="jobInfo(id)?.latest">
            <div class="flex items-center gap-1.5">
              <UIcon
                :name="stateIcon(jobInfo(id)!.latest!.state)"
                class="size-5"
                :class="'text-' + stateColor(jobInfo(id)!.latest!.state)"
              />
              <span class="capitalize-first">{{ jobInfo(id)!.latest!.state }}</span>
            </div>
            <ULink
              :to="consoleUrl(jobInfo(id)!.latest!.execution)"
              target="_blank"
              class="text-xs text-muted hover:underline"
              >{{ jobInfo(id)!.latest!.execution.split("/").pop() }}</ULink
            >
            <p class="text-xs text-muted">
              {{ localTime(jobInfo(id)!.latest!.createdAt) }}
            </p>
          </template>
          <span v-else-if="jobInfo(id)?.latest === null" class="text-muted"
            >Never run</span
          >
          <span v-else class="text-muted">Unavailable</span>
        </div>
      </template>
      <template #when-cell="{ row: { original: { id } } }">
        <span v-if="jobInfo(id)?.latest?.createdAt" class="text-sm">
          {{ age(jobInfo(id)!.latest!.createdAt, now.getTime()) }}
        </span>
      </template>
      <template #region-cell>
        <span class="text-sm text-muted">us-west1</span>
      </template>
      <template #actions-header><span class="sr-only">Actions</span></template>
      <template #actions-cell="{ row: { original: { id } } }">
        <div class="flex justify-end">
          <UButton
            icon="i-heroicons-play"
            color="neutral"
            variant="outline"
            :aria-label="'Execute ' + id"
            :disabled="busy || data?.cached || jobInfo(id)?.allowed !== true"
            @click="review(id)"
            >Execute</UButton
          >
        </div>
      </template>
    </UTable>
    <UAlert
      v-if="activeRun"
      class="mb-4"
      :color="stateColor(activeRun.state)"
      variant="subtle"
      :title="activeRun.job + ': ' + activeRun.state"
      data-testid="active-run"
    >
      <template #description>
        <p v-if="activeRun.state === 'failed'">
          The execution failed. Check the execution logs before running it again.
        </p>
        <p v-else-if="activeRun.state === 'unknown' && !activeRun.hasOperation">
          Submission outcome unknown. Check Cloud Run execution history before
          running it again.
        </p>
        <p v-if="polledAt && !terminal.includes(activeRun.state)">
          Status as of {{ localTime(polledAt, { seconds: true, year: false }) }}
          · {{ age(polledAt, now.getTime()) }}
          <UBadge
            v-if="freshness(polledAt, POLL_MS, now.getTime()) !== 'fresh'"
            :color="
              freshness(polledAt, POLL_MS, now.getTime()) === 'stale'
                ? 'warning'
                : 'error'
            "
            >{{ freshness(polledAt, POLL_MS, now.getTime()) }}</UBadge
          >
        </p>
        <p v-else-if="!terminal.includes(activeRun.state)">
          Checking status every {{ POLL_MS / 1000 }}s…
        </p>
        <ULink
          v-if="activeRun.execution"
          :to="consoleUrl(activeRun.execution)"
          target="_blank"
          class="underline"
          >{{ activeRun.execution }}</ULink
        >
      </template>
    </UAlert>
    <div class="flex justify-between items-center">
      <h3 class="font-semibold">Execution audit</h3>
      <UButton variant="ghost" @click="poll(true)">Refresh</UButton>
    </div>
    <UTable
      v-if="data?.history.length"
      :data="data.history"
      :get-row-id="(run) => run.id"
      :meta="freshRow"
      :columns="[
        { accessorKey: 'job', header: 'Job' },
        { accessorKey: 'state', header: 'Status' },
        { accessorKey: 'actor', header: 'Actor' },
        { accessorKey: 'createdAt', header: 'Requested' },
        { accessorKey: 'updatedAt', header: 'Updated' },
        { accessorKey: 'execution', header: 'Execution' },
      ]"
    >
      <template #state-cell="{ row: { original: run } }">
        <UBadge :color="stateColor(run.state)" variant="subtle">{{
          run.state
        }}</UBadge>
      </template>
      <template #createdAt-cell="{ row: { original: run } }">{{
        localTime(run.createdAt, { seconds: true })
      }}</template>
      <template #updatedAt-cell="{ row: { original: run } }">{{
        localTime(run.updatedAt, { seconds: true })
      }}</template>
      <template #execution-cell="{ row: { original: run } }">
        <ULink
          v-if="run.execution"
          :to="consoleUrl(run.execution)"
          target="_blank"
          class="underline"
          >{{ run.execution.split("/").pop() }}</ULink
        >
        <span v-else class="text-muted">{{ run.id }}</span>
      </template>
    </UTable>
    <p v-else class="text-sm text-muted">No execution history available.</p>
    <UModal
      v-model:open="open"
      title="Confirm production job"
      @update:open="
        (v) => {
          if (!v) token = '';
        }
      "
      ><template #body
        ><div v-if="selected" class="space-y-3">
          <UAlert
            color="error"
            variant="subtle"
            title="Runs immediately in production: project notarydash, us-west1."
          />
          <p class="font-semibold">{{ labels[selected][0] }}</p>
          <code>{{ selected }}</code>
          <p>{{ labels[selected][1] }}</p>
        </div></template
      ><template #footer
        ><UButton
          variant="outline"
          @click="
            open = false;
            token = '';
          "
          >Cancel</UButton
        ><UButton color="error" :disabled="busy || !token" @click="execute"
          >Execute {{ selected }}</UButton
        ></template
      ></UModal
    >
  </UCard>
</template>

<style scoped>
.capitalize-first {
  display: inline-block;
}
.capitalize-first::first-letter {
  text-transform: uppercase;
}
</style>
