<script setup lang="ts">
import { localTime } from "~/utils/time.mjs";
import { resourceForm } from "~/utils/resourceForm";
import type { Resource } from "~~/shared/console";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import type {
  Action,
  Context,
  Draft,
  Field,
  Link,
  Outcome,
  Snapshot,
  Value,
  Values,
} from "~~/shared/lab";
const props = defineProps<{ actor: string; initialView?: string }>();
const role = ref("");
const memberRoles = ref<{ label: string; value: string }[]>([]);
const roleLabel = computed(
  () =>
    roleOptions.value.find((item) => item.value === role.value)?.label ||
    role.value,
);
const roleOptions = computed(() => [
  { label: "Viewer", value: "viewer" },
  { label: "Operator", value: "operator" },
  { label: "Admin", value: "admin" },
  { label: "Finance", value: "finance" },
  ...memberRoles.value,
]);
function updateRoles(data: Context) {
  memberRoles.value = data.roles.filter((r) => r.value.startsWith("member-"));
}
const roleHelp = computed(() => {
  const hints: Record<string, string> = {
    viewer: "Check Development without managing resources.",
    operator: "Manage existing services, deployments and jobs.",
    admin: "Manage the simulated workspace, members and settings.",
    finance: "Review spending and billing.",
  };
  if (!role.value) return "Choose Viewer for a first look at Development.";
  return (
    hints[role.value] ?? "Access follows this member’s assigned permissions."
  );
});
const trustedLinks = new Set([
  "https://cloud.google.com/run/pricing",
  "https://cloud.google.com/products/calculator",
  "https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps",
]);
function hasHref(link: Link) {
  return Boolean((link as Link & { href?: string }).href);
}
function trustedHref(link: Link) {
  const href = (link as Link & { href?: string }).href;
  return href && trustedLinks.has(href) ? href : undefined;
}

const scope = ref("");
const context = ref<Context | null>(null);
const snapshot = ref<Snapshot | null>(null);
const stagedDeployment = computed(() => snapshot.value?.stagedDeployment);
const scopeHeading = useTemplateRef("scopeHeading");
const scopeTone = computed(() => {
  const state = snapshot.value?.scope.status;
  if (state === "Running" || state === "Ready") return "success";
  return state === "Stopped" ? "warning" : "neutral";
});
const viewId = ref("applications");
const computeType = ref("All types");
const computeState = ref("All states");
watch([scope, viewId], () => {
  computeType.value = "All types";
  computeState.value = "All states";
});
const computeRows = computed(
  () => view.value?.sections.flatMap((section) => section.rows) ?? [],
);
const computeTypes = computed(() => [
  "All types",
  ...new Set(
    computeRows.value.map((row) => String(row.cells.Type)).filter(Boolean),
  ),
]);
const computeStates = computed(() => [
  "All states",
  ...new Set(computeRows.value.map((row) => row.status || "").filter(Boolean)),
]);
const visibleSections = computed(() => {
  if (!view.value) return [];
  if (view.value.id === "applications")
    return view.value.sections.filter(
      (section) => section.title === "Environments",
    );
  if (view.value.id === "deployments") {
    const sections = view.value.sections;
    const releases = sections.find(
      (section) => section.title === "Active and history",
    );
    return releases
      ? [releases, ...sections.filter((section) => section !== releases)]
      : sections;
  }
  if (view.value.id !== "compute") return view.value.sections;
  return view.value.sections.map((section) => ({
    ...section,
    rows: section.rows.filter(
      (row) =>
        (computeType.value === "All types" ||
          row.cells.Type === computeType.value) &&
        (computeState.value === "All states" ||
          row.status === computeState.value),
    ),
    empty: "No workloads match these filters.",
  }));
});
const action = ref<Action | null>(null);
const values = ref<Values>({});
const draft = ref<Draft | null>(null);
const outcome = ref<(Outcome & { actionId?: string }) | null>(null);
const copyStatus = ref("");
const outcomeCopies = computed(
  () =>
    (
      outcome.value as
        (Outcome & { copy?: { label: string; text: string }[] }) | null
    )?.copy || [],
);
async function copyOutcome(item: { label: string; text: string }) {
  const current = generation;
  const active = outcome.value;
  try {
    await navigator.clipboard.writeText(item.text);
    if (current === generation && active === outcome.value)
      copyStatus.value = `${item.label}: copied`;
  } catch {
    if (current === generation && active === outcome.value)
      copyStatus.value = `${item.label}: could not copy`;
  }
}
watch(outcome, () => {
  copyStatus.value = "";
});
const busy = ref(false);
const error = ref("");
const search = ref("");
const sort = ref("name");
const organization = ref("");
const palette = ref(false);
const paletteQuery = ref("");
let navigatedPaletteResults = false;
watch(palette, () => {
  navigatedPaletteResults = false;
});
function onPaletteInput() {
  navigatedPaletteResults = false;
}
const { play } = useFeedback();
const stack = computed(
  () => (snapshot.value as (Snapshot & { stack?: Resource[] }) | null)?.stack,
);
function preservePaletteHighlight(event: PointerEvent) {
  const root = event.currentTarget;
  const focused = document.activeElement;
  // Reka clears the highlight on pointerleave, including when filtering moves the palette.
  if (
    event.target === root &&
    root instanceof HTMLElement &&
    focused instanceof HTMLInputElement &&
    root.contains(focused)
  ) {
    event.stopImmediatePropagation();
  }
}
function onPaletteKeydown(event: KeyboardEvent) {
  if (!(event.target instanceof HTMLInputElement) || event.isComposing) return;
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    navigatedPaletteResults = true;
    return;
  }
  // Exact search also works when Enter arrives before the filtered results render.
  if (event.key !== "Enter" || navigatedPaletteResults) return;
  const match = snapshot.value?.views.find(
    (v) => v.title.toLowerCase() === paletteQuery.value.trim().toLowerCase(),
  );
  if (match) {
    event.preventDefault();
    event.stopPropagation();
    viewId.value = match.id;
    palette.value = false;
  }
}
const pickerOpen = ref(true);
const filtersOpen = ref(false);
const filtersActive = computed(() =>
  Boolean(search.value || organization.value || sort.value !== "name"),
);
function clearFilters() {
  search.value = "";
  organization.value = "";
  sort.value = "name";
}
let generation = 0;
const wide = useMediaQuery("(min-width: 1024px)");
const destinationItems = computed(() =>
  (snapshot.value?.views || []).map((v) => ({
    label: `${v.group} · ${v.title}`,
    value: v.id,
  })),
);
function resetSelection() {
  generation++;
  busy.value = false;
  scope.value = "";
  snapshot.value = null;
  values.value = {};
  action.value = null;
  draft.value = null;
  outcome.value = null;
  pickerOpen.value = true;
  palette.value = false;
  paletteQuery.value = "";
  expandedGroups.value = [];
  search.value = "";
  sort.value = "name";
}
async function refreshSnapshot() {
  if (!scope.value) return;
  const selected = viewId.value;
  const selectedScope = scope.value;
  await loadScope();
  if (
    scope.value === selectedScope &&
    snapshot.value?.views.some((v) => v.id === selected)
  )
    viewId.value = selected;
}
const view = computed(() =>
  snapshot.value?.views.find((v) => v.id === viewId.value),
);
const viewHeading = useTemplateRef("viewHeading");
// Following a card near the bottom of the stack replaces its opener.
// Keep the environment and the new screen together in view.
watch(
  () => view.value?.id,
  (to, from) => {
    if (!to || !from || action.value) return;
    // The sandbox scrolls inside its window, not the page.
    const pane = viewHeading.value?.closest('[data-slot="body"]') ?? window;
    pane.scrollTo({ top: 0, behavior: "instant" });
    viewHeading.value?.focus({ preventScroll: true });
  },
  { flush: "post" },
);
// The scope header and its details already show these exact values.
const facts = computed(() => {
  const current = snapshot.value?.scope;
  if (!current || !view.value?.facts) return [];
  const context: Record<string, string> = {
    Project: current.project,
    Region: current.region,
    Environment: current.environment,
    Resource: current.resource,
    Service: current.resource,
    Status: current.status,
  };
  return Object.entries(view.value.facts).filter(
    ([key, value]) => context[key] !== value,
  );
});
const organizations = computed(() =>
  [...new Set((context.value?.scopes || []).map((s) => s.organization))].map(
    (v) => ({ label: v, value: v }),
  ),
);
const scopes = computed(() =>
  (context.value?.scopes || [])
    .filter(
      (s) =>
        (!organization.value || s.organization === organization.value) &&
        `${s.environment} ${s.app} ${s.project}`
          .toLowerCase()
          .includes(search.value.toLowerCase()),
    )
    .sort((a, b) =>
      sort.value === "deployed"
        ? b.deployed.localeCompare(a.deployed)
        : a.environment.localeCompare(b.environment),
    ),
);
const groups = computed(() =>
  [...new Set((snapshot.value?.views || []).map((v) => v.group))].map(
    (group) => ({
      id: group,
      label: group,
      items: snapshot
        .value!.views.filter((v) => v.group === group)
        .map((v) => ({
          label: v.title,
          active: viewId.value === v.id,
          description: `${snapshot.value!.scope.project} · ${snapshot.value!.scope.region} · ${snapshot.value!.scope.environment}`,
          onSelect: () => {
            viewId.value = v.id;
            palette.value = false;
          },
        })),
    }),
  ),
);
const accordionItems = computed(() =>
  groups.value.map((g) => ({ label: g.label, value: g.id, items: g.items })),
);
const expandedGroups = ref<string[]>([]);
watch(
  view,
  (value) => {
    if (value && !expandedGroups.value.includes(value.group))
      expandedGroups.value = [...expandedGroups.value, value.group];
  },
  { immediate: true },
);
const setupSections = computed(() =>
  view.value?.id === "applications"
    ? view.value.sections.filter((section) => section.title !== "Environments")
    : [],
);
const quickActions = computed(() =>
  [
    { id: "deployments", label: "View deployments", icon: "square-3-stack-3d" },
    { id: "logs", label: "View logs", icon: "document-text" },
    { id: "jobs", label: "View jobs", icon: "command-line" },
    { id: "compute", label: "View compute", icon: "server" },
  ].filter((item) => snapshot.value?.views.some((v) => v.id === item.id)),
);
const hasApplications = computed(() =>
  snapshot.value?.views.some((item) => item.id === "applications"),
);
const visibleFields = computed(() =>
  (action.value?.fields || []).filter(
    (f) => !f.when || values.value[f.when.key] === f.when.value,
  ),
);
const form = computed(() =>
  action.value && snapshot.value
    ? resourceForm(
        action.value,
        visibleFields.value,
        values.value,
        snapshot.value.scope,
      )
    : undefined,
);
async function request<T>(
  url: string,
  options: { method?: string; body?: Record<string, unknown> } = {},
): Promise<T> {
  return await $fetch<T>(url, {
    method: (options.method as "GET" | "POST") || "GET",
    headers: {
      "X-Iris-Demo-Actor": props.actor,
      "X-Iris-Sandbox": "isolated",
      ...(options.method
        ? {
            "If-Match": String(snapshot.value?.version),
            "Content-Type": "application/json",
          }
        : {}),
    },
    body: options.body,
  });
}
function message(e: unknown) {
  const err = e as {
    data?: { error?: { message?: string } };
    message?: string;
  };
  error.value = err.data?.error?.message || err.message || "Request failed";
}
async function loadContext() {
  if (!role.value) return;
  error.value = "";
  resetSelection();
  filtersOpen.value = false;
  busy.value = true;
  organization.value = "";
  context.value = null;
  const current = generation;
  try {
    const result = await request<Context>(
      `/api/lab?role=${encodeURIComponent(role.value)}`,
    );
    if (current !== generation) return;
    context.value = result;
    updateRoles(result);
  } catch (e) {
    if (current !== generation) return;
    context.value = null;
    if (role.value.startsWith("member-")) {
      memberRoles.value = [];
      role.value = "";
    }
    message(e);
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function loadScope() {
  if (!scope.value) return;
  busy.value = true;
  error.value = "";
  snapshot.value = null;
  values.value = {};
  action.value = null;
  draft.value = null;
  outcome.value = null;
  const current = ++generation;
  try {
    const result = await request<Snapshot>(
      `/api/lab?role=${encodeURIComponent(role.value)}&scope=${encodeURIComponent(scope.value)}`,
    );
    if (current !== generation) return;
    snapshot.value = result;
    pickerOpen.value = false;
    filtersOpen.value = false;
    context.value = result;
    updateRoles(result);
    viewId.value =
      result.views.find((v) => v.id === props.initialView)?.id ??
      result.views.find((v) => v.id === restoringView)?.id ??
      result.views[0]?.id ??
      "";
    await nextTick();
    if (current === generation) scopeHeading.value?.focus();
  } catch (e) {
    if (current === generation) {
      message(e);
      pickerOpen.value = true;
      scope.value = "";
      if (
        role.value.startsWith("member-") &&
        [401, 403].includes((e as { statusCode?: number }).statusCode || 0)
      ) {
        memberRoles.value = [];
        role.value = "";
        context.value = null;
      }
    }
  } finally {
    if (current === generation) busy.value = false;
  }
}
function chooseAction(a: Action, initial: Values = {}) {
  action.value = a;
  values.value = Object.fromEntries(
    a.fields.map((f) => [f.key, initial[f.key] ?? f.value]),
  );
  if (a.id === "new-stage") values.value.reuse = false;
  draft.value = null;
  outcome.value = null;
}
async function reviewStagedChanges() {
  if (busy.value || !stagedDeployment.value?.reviewAction) return;
  chooseAction(stagedDeployment.value.reviewAction);
  if (!action.value?.fields.length) await review(true);
}
async function review(previewOnly = false) {
  if (!action.value || !snapshot.value || form.value?.blocked) return;
  busy.value = true;
  error.value = "";
  const current = generation;
  try {
    const selected = Object.fromEntries(
      visibleFields.value.map((f) => [f.key, values.value[f.key]]),
    );
    const result = await request<Draft>("/api/lab/review", {
      method: "POST",
      body: {
        role: role.value,
        scope: scope.value,
        action: action.value.id,
        values: selected,
      },
    });
    if (current !== generation) return;
    draft.value = result;
    if (draft.value.readOnly && !previewOnly) await apply();
  } catch (e) {
    if (current !== generation) return;
    message(e);
    if ((e as { statusCode?: number }).statusCode === 409) {
      action.value = null;
      draft.value = null;
      const conflict = error.value;
      await refreshSnapshot();
      error.value = conflict;
    }
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function apply() {
  if (!draft.value) return;
  busy.value = true;
  error.value = "";
  const current = generation;
  try {
    const actionId = action.value?.id;
    const result = await request<Outcome>("/api/lab/apply", {
      method: "POST",
      body: { role: role.value, scope: scope.value, id: draft.value.id },
    });
    if (current !== generation) return;
    outcome.value = { ...result, actionId };
    draft.value = null;
    action.value = null;
    const updated = await request<Snapshot>(
      `/api/lab?role=${encodeURIComponent(role.value)}&scope=${encodeURIComponent(scope.value)}`,
    );
    if (current !== generation) return;
    snapshot.value = updated;
    context.value = updated;
    updateRoles(updated);
  } catch (e) {
    if (current !== generation) return;
    message(e);
    if ((e as { statusCode?: number }).statusCode === 409) {
      draft.value = null;
      action.value = null;
      const conflict = error.value;
      await refreshSnapshot();
      error.value = conflict;
    }
  } finally {
    if (current === generation) busy.value = false;
  }
}
async function follow(link: Link) {
  if (link.scope && link.scope !== scope.value) {
    scope.value = link.scope;
    await loadScope();
    if (!snapshot.value || scope.value !== link.scope) return;
  }
  if (link.view) viewId.value = link.view;
  if (link.action) {
    const a = snapshot.value?.views
      .flatMap((v) => v.actions)
      .find((a) => a.id === link.action);
    if (a) chooseAction(a, link.values);
    else error.value = "This action is unavailable in the selected scope.";
  }
  if (link.view && !snapshot.value?.views.some((v) => v.id === link.view))
    error.value = "This destination is unavailable in the selected scope.";
}
function updateField(field: Field, value: unknown) {
  if (
    action.value?.id === "new-stage" &&
    field.key !== "reuse" &&
    values.value[field.key] !== value
  )
    values.value.reuse = false;
  values.value[field.key] =
    field.kind === "number" ? Number(value) : (value as Value);
}
useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "k" &&
    snapshot.value &&
    !document.querySelector('[role="dialog"]:not(.sandbox-window)')
  ) {
    event.preventDefault();
    palette.value = true;
  }
});
// Role, environment and destination reopen as last used, per acting identity.
// The server still decides access: a remembered role it refuses is forgotten.
const memoryKey = () => "iris.sandbox." + props.actor;
function remembered(): { role?: string; scope?: string; view?: string } {
  try {
    return JSON.parse(localStorage.getItem(memoryKey()) || "{}");
  } catch {
    return {};
  }
}
watch([role, scope, viewId, snapshot], () => {
  if (role.value)
    localStorage.setItem(
      memoryKey(),
      JSON.stringify({
        role: role.value,
        scope: scope.value || undefined,
        view: snapshot.value ? viewId.value : remembered().view,
      }),
    );
});
// Only reopening returns to the last destination; picking an environment starts at its first.
let restoringView: string | undefined;
async function restore() {
  const saved = remembered();
  if (!saved.role) return;
  role.value = saved.role;
  await loadContext();
  if (!role.value || !context.value) {
    localStorage.removeItem(memoryKey());
    return;
  }
  if (saved.scope && scopes.value.some((s) => s.id === saved.scope)) {
    scope.value = saved.scope;
    restoringView = saved.view;
    await loadScope();
    restoringView = undefined;
  }
}
onMounted(restore);
watch(
  () => props.actor,
  () => {
    role.value = "";
    filtersOpen.value = false;
    memberRoles.value = [];
    organization.value = "";
    context.value = null;
    resetSelection();
    restore();
  },
);
</script>
<template>
  <UMain class="max-w-7xl mx-auto p-4 sm:p-8 space-y-5">
    <UAlert
      v-if="error"
      color="error"
      :title="error"
      close
      @update:open="error = ''"
    />
    <div :class="snapshot ? 'border-b border-default pb-4' : 'max-w-2xl'">
      <h1
        :class="
          snapshot
            ? 'sr-only'
            : 'text-3xl font-semibold tracking-tight text-highlighted'
        "
      >
        Operations sandbox
      </h1>
      <p v-if="!snapshot && !busy" class="text-muted text-sm mt-2 mb-5">
        Choose a role, then an environment. Changes stay in this simulation.
      </p>
      <div
        v-if="snapshot"
        class="flex flex-wrap items-center justify-between gap-3"
      >
        <div class="min-w-0 wrap-anywhere">
          <p class="text-xs text-muted">Current scope · {{ roleLabel }}</p>
          <h2
            ref="scopeHeading"
            tabindex="-1"
            class="text-xl sm:text-3xl font-semibold tracking-tight text-highlighted mt-1"
          >
            {{ snapshot.scope.organization
            }}<template
              v-if="snapshot.scope.app !== snapshot.scope.organization"
            >
              / {{ snapshot.scope.app }}</template
            >
            / {{ snapshot.scope.environment }}
          </h2>
          <p class="text-sm text-muted mt-1">
            {{ snapshot.scope.project }} · {{ snapshot.scope.region }}
          </p>
        </div>
        <div class="flex items-center flex-wrap gap-2">
          <UBadge :color="scopeTone" variant="soft">{{
            snapshot.scope.status
          }}</UBadge>
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            icon="i-heroicons-arrow-path"
            :loading="busy"
            @click="refreshSnapshot"
            >Refresh</UButton
          >
          <UButton
            size="sm"
            variant="outline"
            color="neutral"
            aria-keyshortcuts="Meta+K Control+K"
            icon="i-heroicons-magnifying-glass"
            @click="palette = true"
            ><span
              >Search<span class="sr-only sm:not-sr-only">
                destinations</span
              ></span
            >
            <UKbd class="hidden sm:inline-flex" value="meta" />
            <UKbd class="hidden sm:inline-flex" value="K" />
          </UButton>
        </div>
      </div>
      <div
        class="flex items-center flex-wrap gap-x-4 gap-y-1"
        :class="{ 'mt-2': snapshot }"
      >
        <UCollapsible
          v-if="snapshot"
          :key="snapshot.scope.id"
          class="contents"
          :ui="{ content: 'order-last w-full min-w-0' }"
        >
          <template #default="{ open }">
            <UButton
              color="neutral"
              variant="link"
              size="sm"
              class="px-0"
              :trailing-icon="
                open ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'
              "
              >Environment details</UButton
            >
          </template>
          <template #content>
            <dl
              class="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm wrap-anywhere"
            >
              <div class="col-span-full">
                <dt class="text-xs text-muted">Resource</dt>
                <dd class="font-mono text-xs mt-1">
                  {{ snapshot.scope.resource }}
                </dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Serving revision</dt>
                <dd>{{ snapshot.scope.revision }}</dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Requests</dt>
                <dd>{{ snapshot.scope.requests.toLocaleString() }}</dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Error rate</dt>
                <dd>{{ snapshot.scope.errors }}%</dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Previews</dt>
                <dd>{{ snapshot.scope.previews }}</dd>
              </div>
            </dl>
          </template>
        </UCollapsible>
        <UCollapsible
          v-model:open="pickerOpen"
          class="contents"
          :ui="{ content: 'order-last w-full min-w-0' }"
        >
          <template v-if="snapshot" #default="{ open }">
            <UButton
              variant="link"
              color="primary"
              size="sm"
              class="px-0"
              :trailing-icon="
                open ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'
              "
              >Change role or environment</UButton
            >
          </template>
          <template #content>
            <UCard
              :class="snapshot ? 'mt-3' : 'max-w-2xl'"
              :ui="{ body: 'space-y-5' }"
            >
              <UFormField label="Simulation role" :help="roleHelp">
                <USelect
                  v-model="role"
                  aria-label="Simulation role"
                  class="w-full"
                  :items="roleOptions"
                  :ui="{ placeholder: 'text-default' }"
                  :disabled="busy"
                  placeholder="Choose a role"
                  @update:model-value="loadContext"
                />
              </UFormField>
              <template v-if="context">
                <UFormField label="Environment">
                  <USelect
                    v-model="scope"
                    aria-label="Environment"
                    class="w-full"
                    :ui="{
                      placeholder: 'text-default',
                      itemLabel: 'whitespace-normal wrap-anywhere',
                      value: 'whitespace-normal text-left wrap-anywhere',
                    }"
                    :items="
                      scopes.map((s) => ({
                        label: [
                          s.organization,
                          s.app !== s.organization && s.app,
                          s.environment,
                          s.region,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                        value: s.id,
                      }))
                    "
                    :disabled="busy || !scopes.length"
                    placeholder="Choose an environment"
                    @update:model-value="loadScope"
                  />
                  <p
                    v-if="!scopes.length"
                    role="status"
                    class="text-muted text-sm mt-2"
                  >
                    No environments found.
                  </p>
                </UFormField>
                <div
                  v-if="context.scopes.length"
                  class="flex flex-wrap gap-2 items-start"
                >
                  <UCollapsible v-model:open="filtersOpen" class="grow min-w-0">
                    <UButton
                      variant="ghost"
                      color="neutral"
                      icon="i-heroicons-magnifying-glass"
                      :trailing-icon="
                        filtersOpen
                          ? 'i-heroicons-chevron-up'
                          : 'i-heroicons-chevron-down'
                      "
                      >Filter environments</UButton
                    >
                    <template #content>
                      <div class="grid gap-3 sm:grid-cols-2 pt-3">
                        <UFormField
                          label="Find environment"
                          class="sm:col-span-2"
                        >
                          <UInput
                            v-model="search"
                            aria-label="Find environment"
                            class="w-full placeholder:text-default"
                            placeholder="Name, app or project"
                            :disabled="busy"
                          />
                        </UFormField>
                        <UFormField label="Organization">
                          <USelect
                            v-model="organization"
                            aria-label="Organization"
                            class="w-full"
                            :items="organizations"
                            :ui="{ placeholder: 'text-default' }"
                            placeholder="All organizations"
                            :disabled="busy"
                            @update:model-value="resetSelection"
                          />
                        </UFormField>
                        <UFormField label="Sort environments">
                          <USelect
                            v-model="sort"
                            aria-label="Sort environments"
                            class="w-full"
                            :items="[
                              { label: 'Name', value: 'name' },
                              { label: 'Last deployment', value: 'deployed' },
                            ]"
                            :disabled="busy"
                          />
                        </UFormField>
                      </div>
                    </template>
                  </UCollapsible>
                  <UButton
                    v-if="filtersActive"
                    variant="link"
                    :disabled="busy"
                    @click="clearFilters"
                  >
                    Clear filters
                  </UButton>
                </div>
              </template>
            </UCard>
          </template>
        </UCollapsible>
      </div>
    </div>
    <UEmpty v-if="busy && !snapshot" title="Loading sandbox…" role="status" />
    <template v-if="snapshot">
      <div class="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <UAccordion
            v-if="wide"
            v-model="expandedGroups"
            type="multiple"
            :items="accordionItems"
            aria-label="Sandbox destinations"
          >
            <template #body="{ item }"
              ><UNavigationMenu
                :items="item.items"
                orientation="vertical"
                :aria-label="item.label"
            /></template> </UAccordion
          ><USelect
            v-else
            v-model="viewId"
            :items="destinationItems"
            aria-label="Sandbox destination"
            class="w-full"
          />
        </div>
        <div v-if="view" :key="view.id" class="space-y-4 min-w-0">
          <UButton
            v-if="view.id !== 'applications' && hasApplications"
            size="sm"
            variant="link"
            color="neutral"
            class="px-0"
            icon="i-heroicons-arrow-left"
            @click="viewId = 'applications'"
            >Back to application</UButton
          >
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h2
                  ref="viewHeading"
                  tabindex="-1"
                  class="text-2xl font-semibold tracking-tight text-highlighted"
                >
                  {{ view.title }}
                </h2>
                <UBadge
                  v-if="view.status"
                  :color="view.tone || 'neutral'"
                  variant="soft"
                  >{{ view.status }}</UBadge
                >
              </div>
              <p
                v-if="view.id !== 'applications'"
                class="text-muted mt-1 text-sm wrap-anywhere"
              >
                {{ view.description }}
              </p>
            </div>
            <SandboxActions
              :view-id="view.id"
              v-if="view.id !== 'applications'"
              :actions="view.actions"
              @choose="chooseAction"
            />
            <section
              v-if="view.id === 'applications' && quickActions.length"
              aria-label="Quick actions"
              class="grid w-full grid-cols-2 sm:w-auto sm:flex sm:flex-wrap gap-2"
            >
              <UButton
                v-for="shortcut in quickActions"
                :key="shortcut.id"
                size="sm"
                class="justify-center max-[360px]:px-1"
                color="neutral"
                variant="outline"
                :icon="'i-heroicons-' + shortcut.icon"
                :ui="{ leadingIcon: 'max-[360px]:hidden' }"
                @click="viewId = shortcut.id"
                >{{ shortcut.label }}</UButton
              >
            </section>
            <UCollapsible
              v-if="
                view.id === 'applications' &&
                (view.actions.length || setupSections.length)
              "
              class="contents"
              :ui="{ content: 'basis-full min-w-0' }"
            >
              <template #default="{ open }">
                <UButton
                  icon="i-heroicons-cog-6-tooth"
                  color="neutral"
                  variant="link"
                  size="sm"
                  class="px-0"
                  :trailing-icon="
                    open ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'
                  "
                  >Application setup</UButton
                >
              </template>
              <template #content>
                <div class="pt-4 space-y-4">
                  <div v-if="view.facts" class="flex flex-wrap gap-2">
                    <UBadge
                      v-for="(value, key) in view.facts"
                      :key="key"
                      color="neutral"
                      variant="soft"
                    >
                      {{ key }}: {{ value }}
                    </UBadge>
                  </div>
                  <SandboxActions
                    :view-id="view.id"
                    :actions="view.actions"
                    @choose="chooseAction"
                  />
                  <SandboxSection
                    v-for="section in setupSections"
                    :key="section.title"
                    :section="section"
                    @follow="follow"
                  />
                </div>
              </template>
            </UCollapsible>
          </div>
          <UAlert v-if="view.notice" :title="view.notice" color="info" />
          <div
            v-if="
              view.id !== 'applications' && view.id !== 'logs' && facts.length
            "
            class="flex flex-wrap gap-2"
          >
            <UBadge
              v-for="[key, value] in facts"
              :key="key"
              variant="soft"
              color="neutral"
              >{{ key }}: {{ value }}</UBadge
            >
          </div>
          <UCollapsible v-if="view.id === 'logs' && facts.length">
            <template #default="{ open }">
              <UButton
                color="neutral"
                variant="link"
                class="px-0"
                size="sm"
                :trailing-icon="
                  open ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'
                "
              >
                Current log filters
              </UButton>
            </template>
            <template #content>
              <dl class="grid gap-3 mt-2 sm:grid-cols-2 lg:grid-cols-3 text-sm">
                <div v-for="[key, value] in facts" :key="key">
                  <dt class="text-muted">{{ key }}</dt>
                  <dd class="wrap-anywhere">{{ value }}</dd>
                </div>
              </dl>
            </template>
          </UCollapsible>
          <div v-if="view.id === 'compute'" class="flex flex-wrap gap-3">
            <UFormField label="Workload type"
              ><USelect v-model="computeType" :items="computeTypes"
            /></UFormField>
            <UFormField label="State"
              ><USelect v-model="computeState" :items="computeStates"
            /></UFormField>
          </div>
          <SandboxSection
            v-for="section in visibleSections"
            :key="section.title"
            :section="section"
            :active-environment="
              view.id === 'applications' ? snapshot.scope.id : undefined
            "
            @follow="follow"
          />
          <StackBoard
            v-if="view.id === 'applications' && stack"
            :state="{ resources: stack }"
            :destinations="snapshot.views.map((v) => v.id)"
            @navigate="viewId = $event"
            @inspect="play('inspect')"
          />
          <div v-if="view.links" class="flex flex-wrap gap-2">
            <template v-for="link in view.links" :key="link.label">
              <ULink
                v-if="trustedHref(link)"
                :to="trustedHref(link)"
                external
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary underline"
                >{{ link.label }}</ULink
              >
              <UButton
                v-else-if="!hasHref(link)"
                variant="outline"
                @click="follow(link)"
                >{{ link.label }}</UButton
              >
            </template>
          </div>
        </div>
      </div>
      <UCard v-if="snapshot.events.length"
        ><h2 class="font-semibold text-lg mb-3">Recent activity</h2>
        <div
          v-for="event in snapshot.events"
          :key="event.id"
          class="py-2 border-b border-default last:border-0 text-sm"
        >
          <strong>{{ event.action }}</strong> · {{ event.result }}
          <span class="text-muted">{{ localTime(event.time) }} · {{ event.detail }}</span>
        </div></UCard
      ></template
    >
    <section
      v-if="stagedDeployment?.count && snapshot"
      aria-label="Staged deployment"
      class="sticky bottom-4 z-10 mx-auto w-fit max-w-full"
    >
      <UCard
        class="shadow-lg"
        :ui="{
          body: 'flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:p-4',
        }"
      >
        <p class="text-sm font-medium" role="status">
          {{ stagedDeployment.count }}
          {{ stagedDeployment.count === 1 ? "change" : "changes" }} to deploy
          <span class="text-muted">· {{ snapshot.scope.environment }}</span>
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            color="neutral"
            variant="outline"
            :disabled="busy || !!stagedDeployment.reviewAction.disabled"
            @click="reviewStagedChanges"
            >Review</UButton
          >
          <UButton
            v-if="stagedDeployment.deployAction"
            aria-label="Deploy staged changes"
            :disabled="busy || !!stagedDeployment.deployAction.disabled"
            @click="chooseAction(stagedDeployment.deployAction)"
            >Deploy</UButton
          >
        </div>
        <p
          v-if="stagedDeployment.deployAction?.disabled"
          class="text-xs text-muted basis-full"
        >
          {{ stagedDeployment.deployAction.disabled }}
        </p>
      </UCard>
    </section>
    <UModal v-model:open="palette" title="Search destinations"
      ><template #body
        ><UCommandPalette
          v-model:search-term="paletteQuery"
          @input.capture="onPaletteInput"
          @keydown.capture="onPaletteKeydown"
          @pointerleave.capture="preservePaletteHighlight"
          :groups="groups"
          placeholder="Search destinations" /></template
    ></UModal>
    <UModal
      :open="!!action"
      title="Review change"
      :description="
        snapshot
          ? [
              snapshot.scope.app,
              snapshot.scope.environment,
              roleLabel,
              'Simulation',
            ].join(' · ')
          : undefined
      "
      :ui="{
        content: 'max-h-[90dvh] flex flex-col',
        body: 'overflow-y-auto min-h-0',
        footer: 'flex-wrap justify-end',
      }"
      @update:open="!$event && ((action = null), (draft = null))"
      ><template #body
        ><div v-if="action" class="space-y-4 min-w-0 break-words">
          <h3 class="font-semibold">{{ action.label }}</h3>
          <p class="text-muted">
            {{ form?.description || action.description }}
          </p>
          <UAlert v-if="error" color="error" :title="error" />
          <template v-if="!draft && form">
            <SandboxFields
              :fields="form.primary"
              :values="values"
              @change="updateField"
            />
            <UCard
              v-if="form.settings.length"
              variant="subtle"
              :ui="{ body: 'p-4 sm:p-4' }"
            >
              <p class="text-sm font-medium text-highlighted">
                Resource settings
              </p>
              <p v-if="form.summary" class="text-sm text-muted mt-1">
                {{ form.summary }}
              </p>
              <dl
                v-if="form.resources.length"
                class="grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-sm wrap-anywhere"
              >
                <div v-for="item in form.resources" :key="item.label">
                  <dt class="text-xs text-muted">{{ item.label }}</dt>
                  <dd>{{ item.value }}</dd>
                </div>
              </dl>
              <UCollapsible class="mt-2">
                <template #default="{ open }">
                  <UButton
                    size="sm"
                    variant="link"
                    class="px-0"
                    :trailing-icon="
                      open
                        ? 'i-heroicons-chevron-up'
                        : 'i-heroicons-chevron-down'
                    "
                    >Customize settings</UButton
                  >
                </template>
                <template #content>
                  <div class="space-y-4 pt-3">
                    <SandboxFields
                      :fields="form.settings"
                      :values="values"
                      @change="updateField"
                    />
                  </div>
                </template>
              </UCollapsible>
            </UCard>
            <UAlert
              v-for="warning in form.warnings"
              :key="warning"
              :title="warning"
              color="warning"
            />
            <SandboxFields
              v-if="form.approval && values.mode !== 'Blank'"
              :fields="[form.approval]"
              :values="values"
              @change="updateField"
            />
          </template>
          <template v-else-if="draft"
            ><p class="font-medium">{{ draft.title }} · {{ draft.target }}</p>
            <p>{{ draft.summary }}</p>
            <div
              v-for="(change, key) in draft.changes"
              :key="key"
              class="min-w-0"
            >
              <p class="font-medium break-all">{{ key }}</p>
              <p
                v-if="typeof change === 'string'"
                class="whitespace-pre-wrap break-all"
              >
                {{ change }}
              </p>
              <JsonResponse v-else :value="change" />
            </div>
            <UAlert
              v-for="warning in draft.warnings"
              :key="warning"
              color="warning"
              :title="warning"
            />
          </template></div
      ></template>
      <template #footer
        ><UButton
          variant="outline"
          color="neutral"
          @click="
            action = null;
            draft = null;
          "
          >{{ draft?.readOnly ? "Close review" : "Cancel" }}</UButton
        ><UButton
          v-if="draft && !draft.readOnly"
          :loading="busy"
          :color="draft.destructive ? 'error' : 'primary'"
          @click="apply"
          >Confirm</UButton
        ><UButton
          v-else-if="action && !draft"
          :disabled="form?.blocked"
          :loading="busy"
          @click="review()"
          >{{ action.readOnly ? "Inspect" : "Review change" }}</UButton
        ></template
      >
    </UModal>
    <UModal
      :open="!!outcome"
      title="Result"
      @update:open="!$event && (outcome = null)"
      ><template #body
        ><div v-if="outcome" class="space-y-3 min-w-0 break-words">
          <UBadge
            :color="outcome.status === 'partial' ? 'warning' : 'primary'"
            >{{
              outcome.status === "partial"
                ? "Partially completed"
                : outcome.status
            }}</UBadge
          >
          <h3 class="font-semibold">{{ outcome.title }}</h3>
          <ResourceMetrics
            v-if="outcome.actionId === 'inspect-resource-metrics'"
            :outcome="outcome"
          />
          <template v-else>
            <p>{{ outcome.detail }}</p>
            <p v-for="(value, key) in outcome.facts" :key="key">
              {{ key }}: {{ value }}
            </p>
            <div v-for="section in outcome.sections" :key="section.title">
              <h4 class="font-semibold">{{ section.title }}</h4>
              <p v-if="section.description" class="text-muted">
                {{ section.description }}
              </p>
              <p v-if="!section.rows.length">
                {{ section.empty || "No results" }}
              </p>
              <div
                v-for="row in section.rows"
                :key="row.id"
                class="py-2 border-b border-default"
              >
                <p v-for="(value, key) in row.cells" :key="key">
                  {{ key }}: {{ value }}
                </p>
              </div>
            </div>
          </template>
          <div v-if="outcomeCopies.length" class="flex flex-wrap gap-2">
            <UButton
              v-for="item in outcomeCopies"
              :key="item.label"
              variant="outline"
              @click="copyOutcome(item)"
              >{{ item.label }}</UButton
            >
          </div>
          <p v-if="copyStatus" role="status" class="text-sm break-all">
            {{ copyStatus }}
          </p>
          <UButton
            v-for="link in outcome.links"
            :key="link.label"
            variant="outline"
            @click="
              follow(link);
              outcome = null;
            "
            >{{ link.label }}</UButton
          >
        </div></template
      ></UModal
    >
  </UMain>
</template>
