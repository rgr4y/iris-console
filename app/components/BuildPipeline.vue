<script setup lang="ts">
import { age, freshness, localTime } from "~/utils/time.mjs";
import { useEventListener, useIntervalFn, useNow } from "@vueuse/core";
type Trigger = {
  id: string;
  name: string;
  branch?: string;
  repo?: string;
  reason?: string;
  allowed: boolean;
  disabled: boolean;
  approval: boolean;
};
type Build = {
  id: string;
  triggerId?: string;
  repo?: string;
  branch?: string;
  status: string;
  created?: string;
  started?: string;
  finished?: string;
  commit?: string;
  steps: { name: string; status: string }[];
  images: string[];
  targets: string[];
};
type Group = {
  region: string;
  builds?: Build[];
  triggers?: Trigger[];
  feedError?: string;
  triggerError?: string;
  targetsUnavailable?: boolean;
};
type Feed = {
  project: string;
  groups: Group[];
  checkedAt: string;
  fresh: boolean;
  cached?: boolean;
};
type Review = {
  name: string;
  repo?: string;
  region: string;
  branch: string;
  token?: string;
  missing: string[];
  approval: boolean;
};
const data = shallowRef<Feed>();
const polling = ref(false),
  loading = ref(false),
  problem = ref(""),
  message = ref("");
// The selected build is part of the URL: #builds/<region>/<id>.
const selected = useRouteItem(),
  choice = ref(""),
  modal = ref(false),
  review = ref<Review>(),
  actionError = ref(""),
  submitting = ref(false);
const active = (s: string) => ["PENDING", "QUEUED", "WORKING"].includes(s);
function tone(s: string) {
  return s === "SUCCESS"
    ? "success"
    : active(s)
      ? "primary"
      : s === "STATUS_UNKNOWN" || s === "CANCELLED"
        ? "neutral"
        : "error";
}
const label = (s: string) =>
  s === "STATUS_UNKNOWN"
    ? "Not reported"
    : s.charAt(0) + s.slice(1).toLowerCase().replaceAll("_", " ");
const triggers = computed(
  () =>
    data.value?.groups.flatMap(
      (g) =>
        g.triggers?.map((t) => ({
          ...t,
          region: g.region,
          key: g.region + "/" + t.id,
          label: t.name + " · " + g.region,
        })) ?? [],
    ) ?? [],
);
const launchers = computed(() =>
  triggers.value
    .filter((t) => t.allowed)
    .sort((a, b) => a.name.localeCompare(b.name)),
);
const trigger = computed(() =>
  triggers.value.find((t) => t.key === choice.value),
);
const rows = computed(
  () =>
    data.value?.groups
      .flatMap(
        (g) =>
          g.builds?.map((b) => {
            const t = triggers.value.find(
              (t) => t.id === b.triggerId && t.region === g.region,
            );
            return {
              ...b,
              key: g.region + "/" + b.id,
              region: g.region,
              unavailable: g.targetsUnavailable,
              title: t?.name || b.repo || b.id.slice(0, 8),
              repository: b.repo || t?.repo,
            };
          }) ?? [],
      )
      .sort(
        (a, b) =>
          Number(active(b.status)) - Number(active(a.status)) ||
          (b.created || "").localeCompare(a.created || ""),
      ) ?? [],
);
const running = computed(() => rows.value.filter((b) => active(b.status)));
// Polling expects a new check every 12s while builds run, 45s otherwise.
const now = useNow({ scheduler: (cb) => useIntervalFn(cb, 5000) });
// A stored snapshot shows its age and a refresh indicator instead of a staleness badge.
const staleness = computed(() =>
  data.value && !data.value.cached
    ? freshness(
        data.value.checkedAt,
        running.value.length ? 12000 : 45000,
        now.value.getTime(),
      )
    : "fresh",
);
const current = computed(
  () => rows.value.find((b) => b.key === selected.value) ?? rows.value[0],
);
const warnings = computed(() =>
  data.value?.groups
    .flatMap((g) => [g.feedError, g.triggerError])
    .filter(Boolean)
    .join(" · "),
);
const date = (s?: string) => localTime(s, { year: false });
const stages = computed(() => {
  const b = current.value;
  if (!b) return [];
  return [
    {
      title: "Repository",
      icon: "i-heroicons-code-bracket",
      text: b.repository || "Source unavailable",
      hint: [b.branch, b.commit?.slice(0, 8)].filter(Boolean).join(" · "),
    },
    {
      title: "Build",
      icon: "i-heroicons-command-line",
      text: label(b.status),
      hint:
        b.steps.filter((s) => s.status === "SUCCESS").length +
        " of " +
        b.steps.length +
        " steps passed",
    },
    {
      title: "Image",
      icon: "i-heroicons-cube",
      text: b.images.length
        ? b.images.length + " image" + (b.images.length === 1 ? "" : "s")
        : "No image reported",
      hint: b.images.some((i) => i.includes("@sha256:"))
        ? "Digest recorded"
        : "",
    },
    {
      title: "Applications",
      icon: "i-heroicons-server",
      text: b.targets.length
        ? b.targets.join(", ")
        : b.unavailable
          ? "Not verified"
          : "No matching digest",
      hint: b.targets.length ? "Configured image match" : "",
    },
  ];
});
const stop = new AbortController();
let timer: ReturnType<typeof setTimeout>;
// Builds and triggers new or changed since the data on screen fade in.
const changed = ref(new Set<string>());
let settled = false;
const items = (feed?: Feed) =>
  feed?.groups.flatMap((g) =>
    [...(g.builds ?? []), ...(g.triggers ?? [])].map((item) => ({
      key: g.region + "/" + item.id,
      item,
    })),
  );
let nextRun = "";
async function api<T>(action = "", body?: unknown) {
  const res = await fetch("/api/builds" + action, {
    method: body ? "POST" : "GET",
    headers: {
      "X-Iris-Demo-Actor": "google",
      ...(body
        ? { "Content-Type": "application/json", "X-Iris-Build": "explicit" }
        : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: stop.signal,
    redirect: "error",
  });
  const result = await res.json();
  if (!res.ok) {
    if ([401, 403].includes(res.status) && !action) data.value = undefined;
    throw Error(result.error?.message || "Cloud Build is unavailable.");
  }
  return result as T;
}
async function refresh() {
  if (loading.value) return;
  clearTimeout(timer);
  loading.value = true;
  try {
    const next = await api<Feed>();
    changed.value = changedKeys(items(data.value), items(next)!, (x) => x.key);
    data.value = next;
    problem.value = "";
    if (nextRun && rows.value.some((b) => b.key === nextRun)) {
      selected.value = nextRun;
      nextRun = "";
    }
  } catch (e) {
    problem.value = (e as Error).message;
  } finally {
    settled = true;
    loading.value = false;
    if (!stop.signal.aborted && !document.hidden) {
      polling.value = true;
      timer = setTimeout(
        refresh,
        running.value.length || nextRun ? 12000 : 45000,
      );
    }
  }
}
onMounted(() => {
  readSnapshot<Feed>("/api/builds", {
    headers: { "X-Iris-Demo-Actor": "google" },
    signal: stop.signal,
    redirect: "error",
  }).then((snapshot) => {
    if (snapshot && !settled) data.value = snapshot;
  });
  refresh();
});
useEventListener(document, "visibilitychange", () => {
  clearTimeout(timer);
  polling.value = false;
  if (!document.hidden) refresh();
});
onBeforeUnmount(() => {
  stop.abort();
  clearTimeout(timer);
});
function choose(key: string) {
  choice.value =
    key ||
    triggers.value.find((t) => t.allowed && !t.reason)?.key ||
    triggers.value[0]?.key ||
    "";
  review.value = undefined;
  actionError.value = "";
  modal.value = true;
}
async function submit() {
  if (!trigger.value || submitting.value) return;
  submitting.value = true;
  actionError.value = "";
  const ticket = review.value;
  try {
    if (!ticket) {
      review.value = await api<Review>("/review", {
        id: trigger.value.id,
        region: trigger.value.region,
      });
      return;
    }
    if (!ticket.token) return;
    const result = await api<{ buildId?: string }>("/execute", {
      token: ticket.token,
      confirm: true,
    });
    nextRun = result.buildId ? ticket.region + "/" + result.buildId : "";
    message.value =
      ticket.name +
      " submitted" +
      (result.buildId ? " · " + result.buildId : "") +
      ". Refreshes automatically.";
    modal.value = false;
    selected.value = "";
    await refresh();
  } catch (e) {
    actionError.value =
      (e as Error).message + (ticket ? " Check the feed before retrying." : "");
    review.value = undefined;
  } finally {
    submitting.value = false;
  }
}
</script>
<template>
  <div class="space-y-5 min-w-0">
    <div class="flex items-center justify-between gap-3 flex-wrap">
      <div aria-live="polite">
        <p class="font-semibold">
          {{
            data
              ? running.length
                ? running.length + " in progress"
                : warnings
                  ? "Partial build history"
                  : "No builds in progress"
              : "Cloud Build"
          }}
        </p>
        <p class="text-sm text-muted" v-if="data">
          {{ data.project }} · {{ polling ? "Auto-refresh on" : "Paused" }} ·
          {{ localTime(data.checkedAt, { seconds: true, year: false }) }}
          <span
            v-if="data.cached"
            role="status"
            class="inline-flex items-center gap-1"
            >· {{ age(data.checkedAt, now.getTime()) }} ·
            <UIcon name="i-heroicons-arrow-path" class="size-4 animate-spin" />
            Refreshing…</span
          >
          <UBadge
            v-if="staleness !== 'fresh'"
            :color="staleness === 'expired' ? 'error' : 'warning'"
            variant="subtle"
            icon="i-heroicons-clock"
            class="ms-1"
            :label="
              (staleness === 'expired' ? 'Out of date' : 'Stale') +
              ' · updated ' +
              age(data.checkedAt, now.getTime())
            "
          />
        </p>
      </div>
      <div class="flex gap-2">
        <UButton
          icon="i-heroicons-arrow-path"
          aria-label="Refresh builds"
          variant="outline"
          color="neutral"
          :loading="loading"
          @click="refresh"
        />
      </div>
    </div>
    <UAlert
      v-if="problem || warnings"
      color="warning"
      variant="subtle"
      :title="problem || warnings"
      :description="
        problem && data ? 'Showing the last successful check.' : undefined
      "
    />
    <UAlert
      v-if="message"
      color="primary"
      variant="subtle"
      :title="message"
      close
      @update:open="message = ''"
    />
    <section
      v-if="launchers.length"
      aria-label="Manual triggers"
      class="grid gap-3 md:grid-cols-3"
    >
      <UCard
        v-for="t in launchers"
        :key="t.key"
        class="min-w-0"
        :class="{ 'iris-fresh': changed.has(t.key) }"
        :ui="{ body: 'p-4 sm:p-4 space-y-3' }"
      >
        <h3 class="font-semibold wrap-anywhere">{{ t.name }}</h3>
        <p class="text-xs text-muted wrap-anywhere">
          {{ t.repo || "Repository" }} · {{ t.region }}
        </p>
        <div class="flex items-center justify-between gap-1">
          <UBadge
            color="neutral"
            variant="subtle"
            icon="i-heroicons-code-bracket"
            >{{ t.branch || "No branch" }}</UBadge
          >
          <UButton
            variant="outline"
            size="sm"
            icon="i-heroicons-play"
            :aria-label="'Run ' + t.name"
            :disabled="!!problem || !!t.reason || t.disabled || !!data?.cached"
            @click="choose(t.key)"
            >Run</UButton
          >
        </div>
        <p v-if="t.reason" class="text-xs text-warning">{{ t.reason }}</p>
      </UCard>
    </section>
    <USkeleton v-if="!data && loading" class="h-56" />
    <UEmpty
      v-else-if="data && !current && !warnings"
      title="No builds yet"
      description="New builds will appear here automatically."
    />
    <template v-if="current">
      <section
        class="conveyor rounded-xl border border-default p-3 sm:p-5 space-y-4"
        :class="{ 'iris-fresh': changed.has(current.key) }"
        aria-label="Build pipeline"
      >
        <div class="flex flex-wrap items-center gap-2">
          <UBadge :color="tone(current.status)" variant="subtle">{{
            label(current.status)
          }}</UBadge>
          <h2 class="font-semibold wrap-anywhere">{{ current.title }}</h2>
          <span class="text-muted text-xs"
            >{{ current.region }} · {{ date(current.created) }}</span
          >
          <UButton
            variant="link"
            class="sm:ms-auto"
            trailing-icon="i-heroicons-arrow-top-right-on-square"
            :to="
              'https://console.cloud.google.com/cloud-build/builds;region=' +
              current.region +
              '/' +
              current.id +
              '?project=' +
              data?.project
            "
            target="_blank"
            >Build log</UButton
          >
        </div>
        <div class="grid grid-cols-1 xl:grid-cols-4 gap-4">
          <div
            v-for="(stage, index) in stages"
            :key="stage.title"
            class="min-w-0 relative"
          >
            <UCard class="h-full bg-default" :ui="{ body: 'p-4 sm:p-4' }">
              <div class="flex items-center gap-2 text-sm text-muted">
                <UIcon :name="stage.icon" class="text-primary size-5" />{{
                  stage.title
                }}
              </div>
              <p class="text-sm font-semibold wrap-anywhere mt-2">
                {{ stage.text }}
              </p>
              <p
                v-if="stage.hint"
                class="mt-1 text-xs text-muted wrap-anywhere"
              >
                {{ stage.hint }}
              </p>
              <UProgress
                v-if="index === 1 && active(current.status)"
                class="mt-3"
                size="xs"
                aria-label="Build in progress"
              />
            </UCard>
            <UIcon
              v-if="index < 3"
              name="i-heroicons-arrow-right"
              class="absolute text-primary size-4 left-1/2 top-full rotate-90 xl:rotate-0 xl:left-full xl:top-1/2"
            />
          </div>
        </div>
      </section>
      <div
        class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] items-start"
      >
        <UCard class="min-w-0 lg:order-2" :ui="{ body: 'space-y-3' }">
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-semibold">Build steps</h3>
            <span class="font-mono text-xs">{{ current.id.slice(0, 8) }}</span>
          </div>
          <p v-if="!current.steps.length" class="text-sm text-muted">
            No steps reported yet.
          </p>
          <div
            v-for="(step, i) in current.steps"
            :key="i"
            class="flex gap-3 items-center text-sm"
          >
            <span class="text-muted text-xs tabular-nums">{{ i + 1 }}</span>
            <span class="grow min-w-0 wrap-anywhere">{{ step.name }}</span>
            <UBadge :color="tone(step.status)" variant="subtle" size="sm">{{
              label(step.status)
            }}</UBadge>
          </div>
          <USeparator />
          <ResourceJson
            :key="current.key"
            :value="current"
            source="Build summary · selected fields"
          />
        </UCard>
        <UCard class="min-w-0" :ui="{ body: 'p-2 sm:p-2' }">
          <template #header
            ><h3 class="font-semibold">Recent builds</h3></template
          >
          <UButton
            v-for="b in rows"
            :key="b.key"
            :class="{ 'iris-fresh': changed.has(b.key) }"
            block
            class="p-3 justify-start text-start whitespace-normal"
            :color="current.key === b.key ? 'primary' : 'neutral'"
            :variant="current.key === b.key ? 'soft' : 'ghost'"
            :aria-pressed="current.key === b.key"
            @click="selected = b.key"
          >
            <span class="grow min-w-0 wrap-anywhere"
              ><span class="block">{{ b.title }}</span
              ><span class="block text-xs font-normal text-muted mt-1"
                >{{ b.id.slice(0, 8) }} · {{ date(b.created) }}</span
              ></span
            >
            <UBadge variant="subtle" size="sm" :color="tone(b.status)">{{
              label(b.status)
            }}</UBadge>
          </UButton>
        </UCard>
      </div>
    </template>
    <UModal
      v-model:open="modal"
      :dismissible="!submitting"
      :close="!submitting"
      :title="review ? 'Confirm build' : 'Run trigger'"
      description="Uses the repository and build configuration saved in Google Cloud."
    >
      <template #body
        ><div class="space-y-4 text-sm">
          <template v-if="review">
            <p class="font-semibold wrap-anywhere">{{ review.name }}</p>
            <p class="wrap-anywhere">
              {{ review.repo }} · {{ review.branch }} · {{ review.region }}
            </p>
            <UAlert
              v-if="review.missing.length"
              color="warning"
              title="Runner access required"
              :description="review.missing.join(' · ')"
            />
            <UAlert
              v-else
              color="warning"
              title="This starts a real build"
              :description="
                (review.approval ? 'Approval is required. ' : '') +
                'The latest commit may deploy to production and incur charges.'
              "
            />
          </template>
          <template v-else>
            <UFormField label="Repository trigger"
              ><USelect
                class="w-full"
                :items="launchers"
                v-model="choice"
                value-key="key"
                :disabled="submitting"
                @update:model-value="actionError = ''"
            /></UFormField>
            <p v-if="trigger" class="wrap-anywhere">
              {{ trigger.repo }} · {{ trigger.branch }} · {{ trigger.region }}
            </p>
            <UAlert
              v-if="!data?.fresh"
              variant="subtle"
              title="Sign in again to run a build"
              color="warning"
              description="Manual runs require a sign-in within the last 15 minutes."
              :actions="[
                {
                  label: 'Sign in with Google',
                  color: 'primary',
                  variant: 'solid',
                  to: '/api/google/login?remember=1',
                  external: true,
                },
              ]"
            />
            <UAlert
              v-else-if="!trigger?.allowed || trigger.reason"
              color="warning"
              :title="
                trigger?.reason ||
                'Manual builds are not assigned to this account.'
              "
            />
          </template>
          <UAlert v-if="actionError" color="error" :title="actionError" /></div
      ></template>
      <template #footer
        ><div class="flex justify-end gap-2 w-full">
          <UButton
            color="neutral"
            variant="outline"
            :disabled="submitting"
            @click="modal = false"
            >Cancel</UButton
          >
          <UButton
            v-if="!review"
            :disabled="!data?.fresh || !trigger?.allowed || !!trigger?.reason"
            :loading="submitting"
            @click="submit"
            >Review build</UButton
          >
          <UButton
            v-else-if="review.token"
            :loading="submitting"
            @click="submit"
            >Confirm run</UButton
          >
          <UButton v-else @click="review = undefined">Back</UButton>
        </div></template
      >
    </UModal>
  </div>
</template>
<style scoped>
.conveyor {
  background-image: radial-gradient(
    var(--ui-border-accented) 0.8px,
    transparent 0.9px
  );
  background-size: 16px 16px;
}
</style>
