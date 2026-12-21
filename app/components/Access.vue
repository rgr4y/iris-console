<script setup lang="ts">
import type {
  AccessChange,
  AccessPolicy,
  ConsoleState,
} from "~~/shared/console";

import { canEditAccess, previewAccess } from "~/utils/accessPolicy";
const props = defineProps<{
  state: ConsoleState & AccessPolicy;
  busy: boolean;
}>();
const emit = defineEmits<{ action: [input: AccessChange] }>();
const selectedId = ref(props.state.users[0]?.id);
const user = computed(() =>
  props.state.users.find((person) => person.id === selectedId.value),
);
const sets = ref<string[]>([]);
const grants = ref<string[]>([]);
const denies = ref<string[]>([]);
const locked = computed(() => !canEditAccess(props.state, user.value));
const preview = computed(
  () =>
    user.value &&
    previewAccess(
      user.value,
      {
        sets: sets.value,
        grants: grants.value,
        denies: denies.value,
      },
      props.state.sets,
    ),
);
const effective = computed(() => preview.value?.effective ?? new Set<string>());
const canReview = computed(
  () => !locked.value && !props.busy && Boolean(preview.value?.changes.length),
);
function reset() {
  const person = user.value;
  sets.value = [...(person?.sets ?? [])];
  grants.value = [...(person?.grants ?? [])];
  denies.value = [...(person?.denies ?? [])];
}
watch(user, reset, { immediate: true });
const checkedByGoogle = new Set([
  "compute.read",
  "compute.scale",
  "releases.read",
  "releases.rollback",
]);
const groups = computed(() =>
  Object.entries(props.state.sets).map(([name, permissions]) => {
    const available = permissions.filter((key) =>
      user.value?.base.includes(key),
    ).length;
    return {
      label: name,
      value: name,
      description: available + " of " + permissions.length + " available",
      disabled: !available && !sets.value.includes(name),
    };
  }),
);
const columns = [
  { accessorKey: "permission", header: "Permission" },
  { accessorKey: "ceiling", header: "IAM ceiling" },
  { id: "override", header: "Override" },
  { id: "effective", header: "Effective" },
];
const rows = computed(() =>
  Object.entries(props.state.catalog).map(([permission, description]) => {
    const available = !!user.value?.base.includes(permission);
    const unchecked = props.state.google && !checkedByGoogle.has(permission);
    return {
      permission,
      description,
      available,
      unchecked,
      ceiling: unchecked
        ? "Not checked"
        : available
          ? "Available"
          : "Unavailable",
      options: [
        { label: "Default", value: "default" },
        {
          label: "Grant",
          value: "grant",
          disabled: !available || permission.startsWith("access."),
        },
        { label: "Deny", value: "deny" },
      ],
    };
  }),
);
function setting(permission: string) {
  return denies.value.includes(permission)
    ? "deny"
    : grants.value.includes(permission)
      ? "grant"
      : "default";
}
function override(permission: string, value: string) {
  if (locked.value || props.busy) return;
  if (
    value === "grant" &&
    (!user.value?.base.includes(permission) || permission.startsWith("access."))
  )
    return;
  grants.value = grants.value.filter((key) => key !== permission);
  denies.value = denies.value.filter((key) => key !== permission);
  if (value === "grant") grants.value.push(permission);
  if (value === "deny") denies.value.push(permission);
}
function review() {
  if (!user.value || !canReview.value) return;
  emit("action", {
    action: "access.update",
    resource: user.value.id,
    sets: [...sets.value],
    grants: [...grants.value],
    denies: [...denies.value],
  });
}
</script>
<template>
  <p class="text-muted mb-5">
    {{
      state.google
        ? "Google sign-in provides identity only and grants no cloud permissions. Explore roles and permissions in the sandbox."
        : "Choose a developer to review their access and permission sets."
    }}
  </p>
  <div
    v-if="!state.google"
    class="grid grid-cols-1 gap-5 xl:grid-cols-[238px_minmax(0,1fr)] items-start"
  >
    <UCard :ui="{ body: 'p-3 sm:p-3' }" v-if="!state.google">
      <h2 class="font-semibold px-2 mb-3 flex gap-2 items-center">
        Developers
        <UBadge variant="subtle" color="neutral">{{
          state.users.length
        }}</UBadge>
      </h2>
      <div class="grid gap-1 sm:grid-cols-2 xl:grid-cols-1">
        <UButton
          v-for="person in state.users"
          :key="person.id"
          color="neutral"
          :disabled="busy"
          :aria-pressed="selectedId === person.id"
          :variant="selectedId === person.id ? 'subtle' : 'ghost'"
          class="w-full gap-2 p-2 text-left"
          @click="selectedId = person.id"
        >
          <UAvatar
            :text="person.name.slice(0, 1)"
            size="md"
            class="uppercase"
          />
          <span class="min-w-0 wrap-anywhere"
            >{{ person.name
            }}<small class="block text-muted font-normal">{{
              person.email
            }}</small></span
          >
        </UButton>
      </div>
    </UCard>
    <div
      v-if="user"
      class="min-w-0 space-y-4"
      :class="{ 'xl:col-span-2': state.google }"
    >
      <UCard>
        <div class="flex items-center gap-3 justify-between flex-wrap">
          <UUser
            :name="user.name"
            :description="user.email"
            :avatar="{ text: user.name.slice(0, 1).toUpperCase() }"
            size="lg"
            class="min-w-0 wrap-anywhere"
          />
          <UBadge color="neutral" variant="outline" aria-live="polite"
            >{{ effective.size }} effective permissions</UBadge
          >
        </div>
      </UCard>
      <UAlert
        v-if="state.google"
        color="neutral"
        icon="i-heroicons-lock-closed"
        title="Identity only"
        description="Google sign-in does not check cloud permissions. Use the sandbox to explore simulated access."
      />
      <UAlert
        v-else-if="locked"
        icon="i-heroicons-lock-closed"
        color="neutral"
        :title="
          user.id === state.actor
            ? 'Your own permissions are read-only.'
            : 'You can review these permissions, but cannot edit them.'
        "
      />
      <UCard>
        <h2 class="font-semibold mb-1">Permission sets</h2>
        <p class="text-muted mb-4">
          Sets grant permissions within the developer’s IAM ceiling.
        </p>
        <UCheckboxGroup
          v-model="sets"
          :items="groups"
          variant="card"
          legend="Permission sets"
          :disabled="locked || busy"
          :ui="{
            legend: 'sr-only',
            item: 'opacity-100',
            fieldset: 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3',
          }"
        />
        <div
          v-for="(permissions, name) in state.sets"
          :key="name"
          class="mt-3 text-sm"
        >
          <span class="font-medium">{{ name }}</span>
          <span
            v-for="key in permissions"
            :key="key"
            class="inline-flex items-center ml-2"
          >
            <PermissionHelp :permission="key" :description="state.catalog[key]"
              ><code>{{ key }}</code></PermissionHelp
            >
          </span>
        </div>
      </UCard>
      <UCard>
        <h2 class="font-semibold mb-1">Individual permissions</h2>
        <p class="text-muted mb-4">
          Overrides apply after permission sets. Deny takes precedence.
        </p>
        <UTable
          class="iris-table permissions"
          :data="rows"
          :columns="columns"
          :get-row-id="(row) => row.permission"
          :ui="{ th: 'px-2', td: 'px-2' }"
        >
          <template #permission-cell="{ row }">
            <PermissionHelp
              :permission="row.original.permission"
              :description="row.original.description"
            >
              <code class="text-highlighted font-medium">{{
                row.original.permission
              }}</code>
            </PermissionHelp>
            <small class="block whitespace-normal min-w-44 text-muted">{{
              row.original.description
            }}</small>
          </template>
          <template #ceiling-cell="{ row }">
            <span aria-hidden="true" class="narrow-label">IAM ceiling</span>
            <UBadge
              :color="row.original.available ? 'success' : 'neutral'"
              variant="subtle"
              >{{ row.original.ceiling }}</UBadge
            >
          </template>
          <template #override-cell="{ row }">
            <span aria-hidden="true" class="narrow-label">Override</span>
            <USelect
              :model-value="setting(row.original.permission)"
              :items="row.original.options"
              class="w-28"
              :aria-label="'Override for ' + row.original.permission"
              :disabled="busy || locked || row.original.unchecked"
              @update:model-value="override(row.original.permission, $event)"
            />
          </template>
          <template #effective-cell="{ row }">
            <span aria-hidden="true" class="narrow-label">Effective</span>
            <UBadge
              :color="
                effective.has(row.original.permission) ? 'success' : 'neutral'
              "
              variant="subtle"
              >{{
                effective.has(row.original.permission) ? "Allowed" : "No access"
              }}</UBadge
            >
          </template>
        </UTable>
        <template #footer>
          <div class="flex gap-2 justify-end">
            <UButton
              variant="outline"
              color="neutral"
              :disabled="busy || locked"
              @click="reset"
              >Discard</UButton
            >
            <UButton :disabled="!canReview" :loading="busy" @click="review">{{
              state.google ? "Review simulation" : "Review changes"
            }}</UButton>
          </div>
        </template>
      </UCard>
    </div>
    <UEmpty v-else description="Choose a developer to review permissions." />
  </div>
</template>
