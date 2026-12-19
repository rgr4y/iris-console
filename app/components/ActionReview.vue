<script setup lang="ts">
import type { ConsoleChange, ConsoleState } from "~~/shared/console";
import { canEditAccess, previewAccess } from "~/utils/accessPolicy";
const props = defineProps<{ state: ConsoleState; busy: boolean }>();
const emit = defineEmits<{ confirm: [input: ConsoleChange] }>();
const pending = shallowRef<ConsoleChange>();
const open = ref(false);
const cancel = useTemplateRef("cancel");
let trigger: HTMLElement | undefined;
let version: number;
const access = computed(() => {
  const input = pending.value;
  if (input?.action !== "access.update") return;
  const person = props.state.users?.find((user) => user.id === input.resource);
  if (!person || !props.state.sets || !canEditAccess(props.state, person))
    return;
  return previewAccess(person, input, props.state.sets);
});
const copy = computed(() => {
  const input = pending.value;
  if (input?.action === "access.update")
    return {
      title: "Review permissions",
      description: props.state.google
        ? "This session only. Google IAM stays unchanged."
        : "Update this developer’s simulated access.",
      confirm: props.state.google ? "Apply to simulation" : "Save changes",
    };
  if (input?.action === "compute.scale")
    return {
      title: "Review scaling",
      description:
        input.min === input.max
          ? `Set capacity to ${input.min} fixed instance${input.min === 1 ? "" : "s"}.`
          : "Scale between " + input.min + " and " + input.max + " instances.",
      confirm: "Confirm scaling",
    };
  if (input?.action === "releases.rollback")
    return {
      title: "Review rollback",
      description: "Move all simulated web traffic to this revision.",
      confirm: "Confirm rollback",
    };
  if (input?.action === "jobs.run")
    return {
      title: "Review migration run",
      description: "Run this migration once with its configured arguments.",
      confirm: "Confirm migration run",
    };
  return {
    title: "Review change",
    description: "Select an available action.",
    confirm: "Confirm",
  };
});
const eligible = computed(() => {
  const input = pending.value;
  if (!input || props.busy || props.state.version !== version) return false;
  if (input.action === "access.update")
    return Boolean(access.value?.changes.length);
  if (!props.state.permissions.includes(input.action)) return false;
  if (input.action === "compute.scale")
    return props.state.resources.some((row) => row.id === input.resource);
  if (input.action === "releases.rollback")
    return props.state.revisions.some(
      (row) => row.id === input.resource && !row.serving,
    );
  return input.action === "jobs.run" && input.resource === "notarydash-migrate";
});
function review(input: ConsoleChange) {
  if (props.busy || open.value) return;
  trigger =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
  version = props.state.version;
  pending.value = input;
  open.value = true;
}
function confirmAction() {
  if (!eligible.value || !pending.value) return;
  open.value = false;
  emit("confirm", pending.value);
}
const content = {
  onOpenAutoFocus(event: Event) {
    if (!cancel.value?.$el) return;
    event.preventDefault();
    cancel.value.$el.focus();
  },
  onCloseAutoFocus(event: Event) {
    if (!trigger?.isConnected || trigger.matches(":disabled")) return;
    event.preventDefault();
    trigger.focus();
  },
};
defineExpose({ review });
</script>
<template>
  <UModal
    v-model:open="open"
    :title="copy.title"
    description="Production · simulation"
    :close="false"
    :content="content"
    :ui="{
      content: 'max-w-[min(90vw,520px)]',
      footer: 'justify-end flex-wrap',
    }"
  >
    <template #body>
      <template v-if="access">
        <UUser
          :name="access.person.name"
          :description="access.person.email"
          :avatar="{ text: access.person.name.slice(0, 1).toUpperCase() }"
          class="wrap-anywhere"
        />
        <p class="mt-3 text-sm text-muted">{{ copy.description }}</p>
        <dl class="mt-5 grid gap-3 text-sm">
          <div
            v-for="[label, values] in access.changes"
            :key="label"
            class="flex flex-wrap justify-between gap-2"
          >
            <dt class="text-muted">{{ label }}</dt>
            <dd class="font-medium wrap-anywhere">
              <span v-for="(value, index) in values" :key="value">
                {{ index ? ", " : ""
                }}<PermissionHelp
                  :permission="value"
                  :description="
                    state.catalog?.[value] ?? state.permissionHelp?.[value]
                  "
                />
              </span>
            </dd>
          </div>
        </dl>
        <USeparator class="my-4" />
        <p v-if="!access.gained.length && !access.lost.length" class="text-sm">
          No change to effective access.
        </p>
        <div v-if="access.gained.length">
          <h3 class="font-medium text-sm mb-2">Gains access</h3>
          <div class="flex flex-wrap gap-2">
            <UBadge
              v-for="key in access.gained"
              :key="key"
              color="success"
              variant="subtle"
              ><PermissionHelp
                :permission="key"
                :description="
                  state.catalog?.[key] ?? state.permissionHelp?.[key]
                "
            /></UBadge>
          </div>
        </div>
        <div
          v-if="access.lost.length"
          :class="{ 'mt-4': access.gained.length }"
        >
          <h3 class="font-medium text-sm mb-2">Loses access</h3>
          <div class="flex flex-wrap gap-2">
            <UBadge
              v-for="key in access.lost"
              :key="key"
              color="error"
              variant="subtle"
              ><PermissionHelp
                :permission="key"
                :description="
                  state.catalog?.[key] ?? state.permissionHelp?.[key]
                "
            /></UBadge>
          </div>
        </div>
      </template>
      <template v-else>
        <code class="block wrap-anywhere mb-3 text-highlighted">{{
          pending?.resource
        }}</code>
        <p>{{ copy.description }}</p>
      </template>
      <UAlert
        v-if="open && !busy && !eligible"
        class="mt-3"
        color="warning"
        title="This action is no longer available. Refresh and try again."
      />
    </template>
    <template #footer>
      <UButton
        ref="cancel"
        color="neutral"
        variant="outline"
        @click="open = false"
        >Cancel</UButton
      >
      <UButton :disabled="!eligible" @click="confirmAction">{{
        copy.confirm
      }}</UButton>
    </template>
  </UModal>
</template>
