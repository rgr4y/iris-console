<script setup lang="ts">
import type { Action } from "~~/shared/lab";
const props = defineProps<{ viewId: string; actions: Action[] }>();
const emit = defineEmits<{ choose: [action: Action] }>();

// Prioritize the operations people repeat. The server still supplies the
// available actions, their targets and every reason they may be blocked.
const frequent: Record<string, string[]> = {
  deployments: ["inspect-release", "start-deployment"],
  logs: ["query-logs"],
  databases: ["db-open"],
  buckets: ["bucket-open", "bucket-check"],
  resources: ["resource-find", "dependency-stage"],
  "runtime-web": ["runtime-web-health", "runtime-web-capacity"],
  "runtime-commands": ["runtime-command-filter", "runtime-command-run"],
};
const visible = computed(() =>
  props.actions.filter((action) => !action.rowOnly),
);
const direct = computed(() => {
  const keys = frequent[props.viewId];
  if (!keys) return visible.value.slice(0, 2);
  return keys.flatMap((key) =>
    visible.value.filter((action) => action.id === key),
  );
});
const disabledReasons = computed(() => [
  ...new Set(direct.value.map((action) => action.disabled).filter(Boolean)),
]);
function category(id: string) {
  if (props.viewId !== "deployments") return "";
  if (
    id === "push-deployment" ||
    id === "set-source-access" ||
    id === "set-dependency" ||
    id === "set-pipeline-result" ||
    id === "set-package-eligibility" ||
    id.startsWith("simulate-")
  )
    return "Sandbox events";
  if (id.includes("preview")) return "Previews";
  if (id.includes("cutover") || id.includes("promo") || id === "recover-path")
    return "Promotions and regions";
  if (
    id === "configure-pipeline" ||
    id === "check-dependency" ||
    id === "configure-build"
  )
    return "Build settings";
  return "Releases";
}
const more = computed(() => {
  const actions = visible.value.filter(
    (action) => !direct.value.includes(action),
  );
  const groups =
    props.viewId === "deployments"
      ? [
          "Releases",
          "Build settings",
          "Previews",
          "Promotions and regions",
          "Sandbox events",
        ]
      : [""];
  return groups.flatMap((heading) => {
    const entries = actions.filter((action) => category(action.id) === heading);
    if (!entries.length) return [];
    return [
      [
        ...(heading ? [{ label: heading, type: "label" as const }] : []),
        ...entries.map((a) => ({
          label: a.label,
          description: a.disabled,
          disabled: !!a.disabled,
          onSelect: () => emit("choose", a),
        })),
      ],
    ];
  });
});
</script>

<template>
  <div v-if="visible.length" class="flex flex-wrap items-start gap-2">
    <UButton
      v-for="(a, i) in direct"
      :key="a.id"
      :disabled="!!a.disabled"
      :title="a.disabled"
      :variant="i === 0 && a.readOnly ? 'solid' : 'outline'"
      @click="emit('choose', a)"
      >{{ a.label }}</UButton
    >
    <UDropdownMenu
      v-if="more.length"
      :items="more"
      :ui="{
        content: 'max-w-[min(22rem,calc(100vw-2rem))]',
        itemLabel: 'whitespace-normal',
        itemDescription: 'whitespace-normal wrap-anywhere',
      }"
    >
      <UButton
        variant="outline"
        color="neutral"
        trailing-icon="i-heroicons-chevron-down"
      >
        More actions
      </UButton>
    </UDropdownMenu>
    <p
      v-for="reason in disabledReasons"
      :key="reason"
      class="basis-full text-sm text-muted"
    >
      {{ reason }}
    </p>
  </div>
</template>
