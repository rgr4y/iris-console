<script setup lang="ts">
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
const stagedDeployment = computed(
  () => snapshot.value?.stagedDeployment,
);
const viewId = ref("applications");
const computeType = ref("All types");
const computeState = ref("All states");
watch([scope, viewId], () => {
  computeType.value = "All types";
  computeState.value = "All states";
});
const computeRows = computed(() => view.value?.sections.flatMap(section => section.rows) ?? []);
const computeTypes = computed(() => ["All types", ...new Set(computeRows.value.map(row => String(row.cells.Type)).filter(Boolean))]);
const computeStates = computed(() => ["All states", ...new Set(computeRows.value.map(row => row.status || "").filter(Boolean))]);
const visibleSections = computed(() => {
  if (!view.value) return [];
  if (view.value.id !== "compute") return view.value.sections;
  return view.value.sections.map(section => ({
    ...section,
    rows: section.rows.filter(row =>
      (computeType.value === "All types" || row.cells.Type === computeType.value) &&
      (computeState.value === "All states" || row.status === computeState.value)),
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
const detail = ref<Record<string, unknown> | null>(null);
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
  detail.value = null;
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
const directActions = computed(() => {
  const actions = view.value?.actions.filter((a) => !a.rowOnly) || [];
  return actions.filter(
    (a, i) =>
      i < 2 || ["Deploy", "Adopt service", "Inspect release"].includes(a.label),
  );
});
const moreActions = computed(() =>
  (view.value?.actions || [])
    .filter((a) => !a.rowOnly && !directActions.value.includes(a))
    .map((a) => ({
      label: a.disabled ? `${a.label} — ${a.disabled}` : a.label,
      disabled: !!a.disabled,
      onSelect: () => chooseAction(a),
    })),
);
function directLinks(links: Link[] = []) {
  return links.filter(
    (link, index) => index < 1 || link.label === "Inspect phases",
  );
}
function moreLinks(links: Link[] = []) {
  return links
    .filter((link) => !directLinks(links).includes(link))
    .map((link) => ({ label: link.label, onSelect: () => follow(link) }));
}
const visibleFields = computed(() =>
  (action.value?.fields || []).filter(
    (f) => !f.when || values.value[f.when.key] === f.when.value,
  ),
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
    context.value = result;
    updateRoles(result);
    viewId.value = result.views.find((v) => v.id === props.initialView)?.id ?? result.views[0]?.id ?? "";
  } catch (e) {
    if (current === generation) {
      message(e);
      if (
        role.value.startsWith("member-") &&
        [401, 403].includes((e as { statusCode?: number }).statusCode || 0)
      ) {
        memberRoles.value = [];
        role.value = "";
        context.value = null;
        scope.value = "";
        pickerOpen.value = true;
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
  draft.value = null;
  outcome.value = null;
}
async function reviewStagedChanges() {
  if (busy.value || !stagedDeployment.value?.reviewAction) return;
  chooseAction(stagedDeployment.value.reviewAction);
  if (!action.value?.fields.length) await review(true);
}
async function review(previewOnly = false) {
  if (!action.value || !snapshot.value) return;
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
  values.value[field.key] =
    field.kind === "number" ? Number(value) : (value as Value);
}
useEventListener(window, "keydown", (event: KeyboardEvent) => {
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "k" &&
    snapshot.value
  ) {
    event.preventDefault();
    palette.value = true;
  }
});
watch(
  () => props.actor,
  () => {
    role.value = "";
    memberRoles.value = [];
    organization.value = "";
    context.value = null;
    resetSelection();
  },
);
</script>
<template>
  <UMain class="max-w-7xl mx-auto p-4 sm:p-8 space-y-6">
    <div class="flex flex-wrap justify-between items-start gap-4">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-3xl font-semibold tracking-tight">
            Operations sandbox
          </h1>
        </div>
        <p class="text-muted mt-2">
          Explore isolated infrastructure with a role and environment of your
          choice.
        </p>
      </div>
      <UButton
        v-if="snapshot"
        variant="outline"
        color="neutral"
        @click="palette = true"
        >Search destinations <UKbd value="meta" /> <UKbd value="K"
      /></UButton>
    </div>
    <UAlert
      v-if="error"
      color="error"
      :title="error"
      close
      @update:open="error = ''"
    />
    <UCollapsible v-model:open="pickerOpen">
      <UButton v-if="snapshot" variant="outline" color="neutral" class="mb-2"
        >Change role or environment</UButton
      >
      <template #content
        ><UCard
          ><div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <UFormField label="Simulation role"
              ><USelect
                v-model="role"
                aria-label="Simulation role"
                class="w-full"
                :items="roleOptions"
                :disabled="busy"
                placeholder="Choose a role"
                @update:model-value="loadContext" /></UFormField
            ><UFormField label="Organization"
              ><USelect
                v-model="organization"
                aria-label="Organization"
                class="w-full"
                :items="organizations"
                placeholder="All organizations"
                :disabled="!context || busy"
                @update:model-value="resetSelection" /></UFormField
            ><UFormField label="Find environment"
              ><UInput
                v-model="search"
                aria-label="Find environment"
                class="w-full"
                placeholder="Search environments"
                :disabled="!context || busy" /></UFormField
            ><UFormField label="Sort environments"
              ><USelect
                v-model="sort"
                aria-label="Sort environments"
                class="w-full"
                :items="[
                  { label: 'Name', value: 'name' },
                  { label: 'Last deployment', value: 'deployed' },
                ]"
                :disabled="!context || busy"
            /></UFormField>
          </div>
          <div v-if="context" class="mt-4">
            <UFormField label="Environment"
              ><USelect
                v-model="scope"
                aria-label="Environment"
                class="w-full sm:max-w-md"
                :items="
                  scopes.map((s) => ({
                    label: `${s.organization} · ${s.app} · ${s.environment} · ${s.region}`,
                    value: s.id,
                  }))
                "
                :disabled="busy"
                placeholder="Choose an environment"
                @update:model-value="loadScope"
            /></UFormField>
            <p v-if="!scopes.length" class="text-muted text-sm mt-2">
              No environments found.
            </p>
          </div></UCard
        ></template
      >
    </UCollapsible>
    <UEmpty v-if="busy && !snapshot" title="Loading sandbox…" role="status" />
    <template v-if="snapshot"
      ><div
        class="rounded-xl bg-primary/5 border border-primary/20 p-5 flex flex-wrap gap-4 justify-between"
      >
        <div>
          <p class="text-xs text-muted">Current scope · {{ roleLabel }}</p>
          <h2 class="text-xl font-semibold mt-1">
            {{ snapshot.scope.organization
            }}<template
              v-if="snapshot.scope.app !== snapshot.scope.organization"
            >
              / {{ snapshot.scope.app }}</template
            >
            / {{ snapshot.scope.environment }}
          </h2>
          <p class="text-sm text-muted mt-1 break-all">
            {{ snapshot.scope.project }} · {{ snapshot.scope.region }} ·
            {{ snapshot.scope.resource }}
          </p>
        </div>
        <div>
          <UButton
            variant="ghost"
            size="xs"
            :loading="busy"
            @click="refreshSnapshot"
            >Refresh</UButton
          >
          <p class="text-xs text-muted">Serving revision</p>
          <p class="font-semibold mt-1">{{ snapshot.scope.revision }}</p>
          <UBadge color="success" variant="soft">{{
            snapshot.scope.status
          }}</UBadge>
        </div>
      </div>
      <div class="grid grid-cols-3 gap-2 sm:gap-3">
        <UCard :ui="{ body: 'p-3 sm:p-5' }"
          ><p class="text-muted text-xs sm:text-sm">Requests</p>
          <p class="text-lg sm:text-2xl font-semibold">
            {{ snapshot.scope.requests }}
          </p></UCard
        ><UCard :ui="{ body: 'p-3 sm:p-5' }"
          ><p class="text-muted text-xs sm:text-sm">Error rate</p>
          <p class="text-lg sm:text-2xl font-semibold">
            {{ snapshot.scope.errors }}%
          </p></UCard
        ><UCard :ui="{ body: 'p-3 sm:p-5' }"
          ><p class="text-muted text-xs sm:text-sm">Previews</p>
          <p class="text-lg sm:text-2xl font-semibold">
            {{ snapshot.scope.previews }}
          </p></UCard
        >
      </div>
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
        <div v-if="view" class="space-y-4 min-w-0">
          <div class="flex flex-wrap justify-between gap-3">
            <div>
              <h2 class="text-2xl font-semibold">
                {{ view.title }}
                <UBadge
                  v-if="view.status"
                  :color="view.tone || 'neutral'"
                  variant="soft"
                  >{{ view.status }}</UBadge
                >
              </h2>
              <p class="text-muted">{{ view.description }}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton
                v-for="a in directActions"
                :key="a.id"
                :disabled="!!a.disabled"
                :title="a.disabled"
                @click="chooseAction(a)"
                >{{ a.label }}</UButton
              >
              <UDropdownMenu v-if="moreActions.length" :items="moreActions"
                ><UButton variant="outline" color="neutral"
                  >More actions</UButton
                ></UDropdownMenu
              >
            </div>
          </div>
          <p
            v-for="a in view.actions.filter((a) => a.disabled && !a.rowOnly)"
            :key="a.id"
            class="text-sm text-muted"
          >
            {{ a.label }}: {{ a.disabled }}
          </p>
          <UAlert v-if="view.notice" :title="view.notice" color="info" />
          <div v-if="view.facts" class="flex flex-wrap gap-2">
            <UBadge
              v-for="(value, key) in view.facts"
              :key="key"
              variant="soft"
              color="neutral"
              >{{ key }}: {{ value }}</UBadge
            >
          </div>
          <StackBoard
            v-if="view.id === 'applications' && stack"
            :state="{ resources: stack }"
            :destinations="snapshot.views.map((v) => v.id)"
            @navigate="viewId = $event"
            @inspect="play('inspect')"
          />
          <div v-if="view.id === 'compute'" class="flex flex-wrap gap-3">
            <UFormField label="Workload type"><USelect v-model="computeType" :items="computeTypes" /></UFormField>
            <UFormField label="State"><USelect v-model="computeState" :items="computeStates" /></UFormField>
          </div>
          <UCard v-for="section in visibleSections" :key="section.title"
            ><h3 class="font-semibold text-lg">{{ section.title }}</h3>
            <p v-if="section.description" class="text-sm text-muted">
              {{ section.description }}
            </p>
            <UEmpty
              v-if="!section.rows.length"
              :title="section.empty || 'Nothing here yet'"
            />
            <div
              v-for="row in section.rows"
              :key="row.id"
              class="py-4 border-b border-default last:border-0"
            >
              <div class="flex flex-wrap gap-x-5 gap-y-2">
                <div v-for="(value, key) in row.cells" :key="key">
                  <p class="text-xs text-muted">{{ key }}</p>
                  <p class="font-medium break-all">{{ value }}</p>
                </div>
                <UBadge
                  v-if="row.status"
                  :color="row.tone || 'neutral'"
                  variant="soft"
                  >{{ row.status }}</UBadge
                >
              </div>
              <div class="flex flex-wrap gap-2 mt-3">
                <UButton
                  v-if="row.details"
                  size="xs"
                  variant="outline"
                  color="neutral"
                  @click="detail = row.details"
                  >Details</UButton
                ><UButton
                  v-for="link in directLinks(row.links)"
                  :key="link.label"
                  size="xs"
                  variant="outline"
                  @click="follow(link)"
                  >{{ link.label }}</UButton
                ><UDropdownMenu
                  v-if="moreLinks(row.links).length"
                  :items="moreLinks(row.links)"
                  ><UButton size="xs" variant="outline" color="neutral"
                    >More options</UButton
                  ></UDropdownMenu
                >
              </div>
            </div></UCard
          >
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
          <span class="text-muted">{{ event.time }} · {{ event.detail }}</span>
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
        :ui="{ body: 'flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:p-4' }"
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
        <p v-if="stagedDeployment.deployAction?.disabled" class="text-xs text-muted basis-full">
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
      :ui="{
        content: 'max-h-[90dvh] flex flex-col',
        body: 'overflow-y-auto min-h-0',
        footer: 'flex-wrap justify-end',
      }"
      @update:open="!$event && ((action = null), (draft = null))"
      ><template #body
        ><div v-if="action" class="space-y-4 min-w-0 break-words">
          <h3 class="font-semibold">{{ action.label }}</h3>
          <p class="text-muted">{{ action.description }}</p>
          <UAlert v-if="error" color="error" :title="error" /><template
            v-if="!draft"
            ><UFormField
              v-for="field in visibleFields"
              :key="field.key"
              :label="field.label"
              :description="field.description"
              ><USelect
                v-if="field.kind === 'select'"
                :model-value="String(values[field.key] ?? '')"
                :items="field.options"
                class="w-full"
                @update:model-value="updateField(field, $event)" /><USwitch
                v-else-if="field.kind === 'toggle'"
                :model-value="Boolean(values[field.key])"
                @update:model-value="updateField(field, $event)" /><UTextarea
                v-else-if="field.kind === 'textarea'"
                :model-value="String(values[field.key] ?? '')"
                class="w-full"
                @update:model-value="updateField(field, $event)" /><UInput
                v-else
                :model-value="String(values[field.key] ?? '')"
                :type="field.kind"
                :min="field.min"
                :max="field.max"
                class="w-full"
                @update:model-value="updateField(field, $event)"
            /></UFormField> </template
          ><template v-else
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
        ><UButton v-else-if="action && !draft" :loading="busy" @click="review()">{{
          action.readOnly ? "Inspect" : "Review change"
        }}</UButton></template
      >
    </UModal>
    <UModal
      :open="!!outcome"
      title="Result"
      @update:open="!$event && (outcome = null)"
      ><template #body
        ><div v-if="outcome" class="space-y-3 min-w-0 break-words">
          <UBadge :color="outcome.status === 'partial' ? 'warning' : 'primary'">{{ outcome.status === "partial" ? "Partially completed" : outcome.status }}</UBadge>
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
    <UModal
      :open="!!detail"
      title="Details"
      @update:open="!$event && (detail = null)"
      ><template #body
        ><div>
          <JsonResponse :value="detail" copy /></div></template
    ></UModal>
  </UMain>
</template>
