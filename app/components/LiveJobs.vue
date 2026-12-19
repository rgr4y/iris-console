<script setup lang="ts">
const labels = {
  "notarydash-migrate": [
    "Run migration",
    "Apply pending Laravel database migrations. This may change production data and schema.",
  ],
  "notarydash-artisan-up": [
    "Leave maintenance mode",
    "Take Laravel out of maintenance mode so the application can serve requests.",
  ],
  "notarydash-artisan-down": [
    "Enter maintenance mode",
    "Put Laravel into maintenance mode. Users may lose access to the application.",
  ],
} as const;
type Job = keyof typeof labels;
type Run = {
  id: string;
  job: string;
  state: string;
  execution?: string;
  hasOperation?: boolean | number;
};
type Snapshot = { enabled?: boolean; jobs: { id: string; allowed: boolean }[]; history: Run[] };
const data = ref<Snapshot>(),
  error = ref(""),
  busy = ref(false),
  open = ref(false);
const selected = ref<Job>(),
  token = ref(""),
  hidden = ref(true);
const controller = new AbortController();
let timer: ReturnType<typeof setTimeout> | undefined;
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
    data.value = await request<Snapshot>();
    hidden.value = data.value.enabled === false;
  } catch (e) {
    if (controller.signal.aborted) return;
    hidden.value = (e as { status?: number }).status === 404;
    data.value = undefined;
    if (!hidden.value) error.value = "Unable to load live jobs.";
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
    await request<Run>("/execute", { token: value });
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
    data.value?.history.some(needsStatus)
  )
    timer = setTimeout(() => poll(false), 7000);
}
async function poll(manual: boolean) {
  if (polling) return;
  polling = true;
  try {
    if (manual) await refresh();
    for (const run of data.value?.history ?? []) {
      if (!needsStatus(run) && !(manual && run.state === "unknown")) continue;
      try {
        const updated = await request<Run>("/status", { id: run.id });
        Object.assign(run, updated);
      } catch {
        if (!controller.signal.aborted)
          error.value = "Execution status unavailable. Refresh to check again.";
      }
    }
  } finally {
    polling = false;
    schedule();
  }
}
onMounted(refresh);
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
      <UBadge color="warning">Live · us-west1</UBadge>
    </div>
    <UAlert v-if="error" color="warning" :title="error" class="my-3" />
    <div class="grid gap-3 my-4 sm:grid-cols-3">
      <div v-for="(copy, id) in labels" :key="id" class="space-y-2">
        <code class="text-xs break-all">{{ id }}</code>
        <p class="text-sm text-muted">{{ copy[1] }}</p>
        <UButton
          :disabled="
            busy || !data?.jobs.some((j) => j.id === id && j.allowed === true)
          "
          @click="review(id)"
          >{{ copy[0] }}</UButton
        >
      </div>
    </div>
    <div class="flex justify-between items-center">
      <h3 class="font-semibold">Execution audit</h3>
      <UButton variant="ghost" @click="poll(true)">Refresh</UButton>
    </div>
    <UTable
      v-if="data?.history.length"
      :data="data.history"
      :columns="[
        { accessorKey: 'job', header: 'Job' },
        { accessorKey: 'state', header: 'Status' },
        { accessorKey: 'createdAt', header: 'Requested' },
        { accessorKey: 'updatedAt', header: 'Updated' },
        { accessorKey: 'id', header: 'Request' },
        { accessorKey: 'execution', header: 'Execution' },
      ]"
    />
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
          <p>Project <strong>notarydash</strong> · us-west1</p>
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
        ><UButton color="warning" :disabled="busy || !token" @click="execute"
          >Confirm execution</UButton
        ></template
      ></UModal
    >
  </UCard>
</template>
