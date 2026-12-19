<script setup lang="ts">
import type { ConsoleState, Resource } from "~~/shared/console";
import { useResizeObserver } from "@vueuse/core";
const { motion } = useMotionPreference();
const props = defineProps<{
  state: Pick<ConsoleState, "resources">;
  destinations?: string[];
}>();
const emit = defineEmits<{ inspect: []; navigate: [destination: string] }>();
const destination = computed(() => {
  const label = selected.value?.label;
  const target =
    label === "Application"
      ? ["runtime-web", "View web service"]
      : label === "Queue workers"
        ? ["runtime-workers", "View worker pools"]
        : ["Database", "Key-value store", "Storage buckets"].includes(
              label || "",
            )
          ? ["resources", "View shared resources"]
          : undefined;
  return target && props.destinations?.includes(target[0]!)
    ? target
    : undefined;
});
interface StackSlot {
  label: string;
  icon: string;
  row: Resource;
  provider: string;
  status: string;
  count: string;
}
const slotId = (row: Resource) =>
  (row as Resource & { slot?: string }).slot || row.id;
const selectedId = ref<string>();
const selected = computed(() =>
  slots.value.find((item) => slotId(item.row) === selectedId.value),
);
const open = ref(false);
const definitions: [string, string, string, string][] = [
  ["Application", "server-stack", "web", "Cloud Run"],
  ["Website", "globe-alt", "www", "Cloud Run"],
  ["WebSockets", "radio", "reverb", "Reverb"],
  ["Queue workers", "queue-list", "queue", "Horizon"],
  ["Scheduler", "clock", "scheduler", "Laravel"],
  ["Job runners", "document-text", "migrate", "Cloud Run Jobs"],
  ["Database", "circle-stack", "prod", "MySQL 8.4"],
  ["Key-value store", "bolt", "cache", "Valkey"],
  ["Storage buckets", "archive-box", "storage", "Amazon S3"],
  ["Tunnel", "cloud", "cloudflared", "Cloudflare"],
  ["Load balancer", "square-3-stack-3d", "ilb", "Internal HTTP"],
  ["ARM worker", "server", "nd-dev-arm64", "Compute Engine"],
];
const slots = computed<StackSlot[]>(() =>
  definitions.flatMap(([label, icon, suffix, provider]) => {
    const row = props.state.resources.find(
      (item) =>
        slotId(item) ===
        (suffix.startsWith("nd-") ? suffix : "notarydash-" + suffix),
    );
    if (!row) return [];
    const units = row.health?.units;
    const status = row.health?.status || "Unknown";
    return [
      {
        label,
        icon,
        row,
        provider: row.provider || provider,
        status,
        count:
          units == null || !row.health
            ? "Unknown"
            : units + " " + row.health.unit + (units === 1 ? "" : "s"),
      },
    ];
  }),
);
const healthy = computed(
  () => slots.value.filter((slot) => slot.status === "Healthy").length,
);
function inspect(slot: StackSlot) {
  emit("inspect");
  selectedId.value = slotId(slot.row);
  open.value = true;
}

const groups: [string, string, string[]][] = [
  ["Network & ingress", "globe-alt", ["ilb", "cloudflared", "www"]],
  [
    "Compute",
    "server",
    ["web", "queue", "scheduler", "migrate", "nd-dev-arm64"],
  ],
  ["Data & services", "circle-stack", ["prod", "cache", "reverb", "storage"]],
];
const lanes = computed(() =>
  groups
    .map(([name, icon, keys]) => ({
      name,
      icon,
      nodes: keys
        .map((key) =>
          slots.value.find(
            (item) =>
              slotId(item.row) ===
              (key.startsWith("nd-") ? key : "notarydash-" + key),
          ),
        )
        .filter((item): item is StackSlot => Boolean(item)),
    }))
    .filter((lane) => lane.nodes.length),
);
const board = ref<HTMLElement>();
const paths = ref<{ path: string; ends: string[] }[]>([]);
const hovered = ref("");
const focused = ref("");
const active = computed(() => hovered.value || focused.value);
const connections: [string, string][] = [
  ["ilb", "web"],
  ["cloudflared", "ilb"],
  ["web", "prod"],
  ["web", "cache"],
  ["web", "storage"],
  ["queue", "cache"],
  ["queue", "prod"],
  ["scheduler", "cache"],
  ["migrate", "prod"],
];
function draw() {
  const el = board.value;
  if (!el) return;
  const bounds = el.getBoundingClientRect();
  const nodes = new Map(
    Array.from(el.querySelectorAll<HTMLElement>("[data-node]"), (node) => [
      node.dataset.node,
      node.getBoundingClientRect(),
    ]),
  );
  paths.value = connections.flatMap(([from, to]) => {
    const a = nodes.get("notarydash-" + from),
      b = nodes.get("notarydash-" + to);
    if (!a || !b) return [];
    const x = a.right - bounds.left,
      y = a.top - bounds.top + 22;
    const endX = b.left - bounds.left,
      endY = b.top - bounds.top + 22;
    const path =
      Math.abs(a.left - b.left) < 1
        ? "M" +
          (a.left - bounds.left + 30) +
          " " +
          (a.top - bounds.top) +
          " V" +
          (b.bottom - bounds.top)
        : "M" + x + " " + y + " H" + (x + endX) / 2 + " V" + endY + " H" + endX;
    return [{ path, ends: ["notarydash-" + from, "notarydash-" + to] }];
  });
}
useResizeObserver(board, draw);
watch(lanes, () => nextTick(draw), { immediate: true });
function fields(slot: StackSlot) {
  const { row, provider, count } = slot;
  if (row.attributes)
    return Object.entries(row.attributes).map(([key, value]) => [
      "cube",
      key,
      value,
    ]);
  const lane = [
    ["cube", "Compute", row.cpu + " · " + row.memory],
    [
      "square-3-stack-3d",
      row.kind === "Worker" ? "Worker pool" : "Autoscaling",
      row.min === row.max
        ? row.min + " fixed"
        : row.min + "–" + row.max + " replicas",
    ],
    ["play", "Running", count],
  ];
  const details: Record<string, string[][]> = {
    "notarydash-ilb": [
      ["globe-alt", "Access", "Internal"],
      ["server", "Default route", "Web"],
      ["radio", "/app/* · /apps/*", "Reverb"],
    ],
    "notarydash-prod": [
      ["circle-stack", "Engine", provider],
      ["cube", "Tier", "8 vCPU · 28 GiB"],
      ["archive-box", "Storage", "500 GB"],
      ["lock-closed", "Access", "Private IP"],
      ["server", "Running", count],
    ],
    "notarydash-cache": [
      ["bolt", "Engine", provider],
      ["cube", "Node", "standard-small"],
      ["square-3-stack-3d", "Topology", count],
      ["server", "Replicas", "0"],
    ],
    "notarydash-migrate": [
      ["document-text", "Runtime", provider],
      ["clock", "Trigger", "On demand"],
      ["play", "Configured", count],
    ],
    "notarydash-storage": [
      ["cloud", "Provider", provider],
      ["archive-box", "Buckets", "Unknown"],
    ],
    "nd-dev-arm64": [
      ["server", "Type", provider],
      ["globe-alt", "Zone", "us-west1-c"],
      ["cube", "Configured", count],
    ],
  };
  return details[slotId(row)] || lane;
}
</script>
<template>
  <UEmpty
    v-if="!slots.length"
    icon="i-heroicons-lock-closed"
    description="No stack resources are visible with these permissions."
  />
  <section v-else class="canvas" aria-label="Application stack">
    <div
      ref="board"
      class="board"
      :class="{ 'motion-enabled': motion === 'standard' }"
      :style="{ '--columns': lanes.length }"
    >
      <svg class="links" aria-hidden="true">
        <path
          v-for="line in paths"
          :key="line.ends.join()"
          :d="line.path"
          pathLength="1"
          :class="{
            lit: line.ends.includes(active),
            reverse: line.ends[1] === active,
          }"
        />
      </svg>
      <section v-for="lane in lanes" :key="lane.name" class="lane">
        <h2
          class="flex justify-between items-center text-xs text-muted mb-3 px-1"
        >
          {{ lane.name
          }}<UBadge size="sm" color="neutral" variant="soft">{{
            lane.nodes.length
          }}</UBadge>
        </h2>
        <UButton
          variant="ghost"
          color="neutral"
          v-for="(slot, position) in lane.nodes"
          :style="{ '--position': position }"
          :key="slotId(slot.row)"
          :data-node="slotId(slot.row)"
          class="node p-0 font-normal"
          aria-haspopup="dialog"
          @click="inspect(slot)"
          @pointerenter="hovered = slotId(slot.row)"
          @pointerleave="hovered = ''"
          @focus="focused = slotId(slot.row)"
          @blur="focused = ''"
        >
          <span class="node-heading"
            ><UIcon
              :name="'i-heroicons-' + slot.icon"
              class="size-5 text-muted shrink-0"
            /><strong class="font-medium text-highlighted">{{
              slot.label
            }}</strong
            ><span class="text-muted text-xs truncate">{{
              slot.provider
            }}</span></span
          >
          <span class="rows">
            <span
              v-for="[icon, label, value] in fields(slot)"
              :key="label"
              class="field"
              ><UIcon
                :name="'i-heroicons-' + icon"
                class="size-4 text-dimmed"
              /><span class="text-muted">{{ label }}</span
              ><span class="text-highlighted text-right">{{
                value
              }}</span></span
            >
            <span class="field"
              ><UIcon
                name="i-heroicons-check-circle"
                class="size-4 text-dimmed"
              /><span class="text-muted">Status</span>
              <span
                class="inline-flex items-center gap-1.5 justify-self-end"
                :class="
                  slot.status === 'Healthy' ? 'text-emerald-800' : 'text-muted'
                "
              >
                <UChip
                  standalone
                  inset
                  size="sm"
                  :color="
                    slot.status === 'Healthy'
                      ? 'success'
                      : slot.status === 'Idle'
                        ? 'neutral'
                        : 'warning'
                  "
                  aria-hidden="true"
                />{{ slot.status }}</span
              ></span
            >
          </span>
        </UButton>
      </section>
    </div>
    <UFieldGroup class="tools" role="group" aria-label="Find a resource">
      <UDropdownMenu
        v-for="lane in lanes"
        :key="lane.name"
        :items="
          lane.nodes.map((slot) => ({
            label: slot.label,
            icon: 'i-heroicons-' + slot.icon,
            onSelect: () => inspect(slot),
          }))
        "
        :content="{ side: 'top', align: 'center' }"
      >
        <UButton
          color="neutral"
          variant="ghost"
          :icon="'i-heroicons-' + lane.icon"
          trailing-icon="i-heroicons-chevron-down"
          :aria-label="lane.name"
        />
      </UDropdownMenu>
    </UFieldGroup>
  </section>
  <div
    v-if="slots.length"
    class="flex items-center justify-between flex-wrap gap-1 text-xs text-muted mt-3 mb-6"
  >
    <span>{{ healthy }} healthy · {{ slots.length }} visible resources</span
    ><span>us-west1 · Simulation</span>
  </div>
  <USlideover
    v-model:open="open"
    :title="selected?.label"
    :description="selected?.row.id"
    :ui="{ content: 'max-w-lg' }"
  >
    <template #body>
      <div v-if="selected" class="space-y-5 text-sm">
        <p>{{ selected.row.detail }}</p>
        <UCard variant="subtle">
          <dl class="grid grid-cols-2 gap-3">
            <dt>Simulated status</dt>
            <dd>{{ selected.status }}</dd>
            <dt>Capacity</dt>
            <dd>{{ selected.count }}</dd>
            <template v-if="selected.row.cpu"
              ><dt>CPU</dt>
              <dd>{{ selected.row.cpu }}</dd>
              <dt>Memory</dt>
              <dd>{{ selected.row.memory }}</dd>
              <dt>Instance range</dt>
              <dd>{{ selected.row.min }} – {{ selected.row.max }}</dd></template
            >
          </dl></UCard
        >
        <UButton
          v-if="!destinations && selected.row.cpu"
          to="#services"
          external
          @click="open = false"
          >View services</UButton
        >
        <UButton
          v-if="destination"
          @click="
            open = false;
            emit('navigate', destination[0]!);
          "
          >{{ destination[1] }}</UButton
        >
        <h3 class="font-semibold">Resource JSON</h3>
        <p class="break-all text-xs text-muted">
          {{
            selected.row.path
              ? "GET " + selected.row.path
              : "Local configuration only · No provider response"
          }}
        </p>
        <JsonResponse
          v-if="open"
          :key="slotId(selected.row)"
          :value="selected.row.raw || selected.row"
          copy
        />
      </div>
    </template>
  </USlideover>
</template>
<style scoped>
.canvas {
  position: relative;
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  background-image: radial-gradient(
    var(--ui-border-accented) 0.8px,
    transparent 0.9px
  );
  background-size: 16px 16px;
  container-type: inline-size;
}
.board {
  display: grid;
  grid-template-columns: repeat(var(--columns), minmax(280px, 1fr));
  gap: 24px;
  position: relative;
  align-items: start;
  padding: 26px 26px 94px;
  isolation: isolate;
}
.lane {
  --lane-accent: var(--ui-primary);
  background: color-mix(in srgb, var(--lane-accent) 7%, var(--ui-bg));
  border-radius: 12px;
  padding: 14px;
}
.lane:nth-of-type(1) {
  --lane-accent: light-dark(#0369a1, #38bdf8);
}
.lane:nth-of-type(3) {
  --lane-accent: var(--ui-secondary);
}
.lane h2,
.node-heading > :first-child {
  color: var(--lane-accent);
}
.links {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  fill: none;
  stroke: var(--ui-border-accented);
  stroke-width: 1.5;
  /* Above the solid lane surfaces, below the interactive cards. */
  z-index: 0;
}
.lit {
  stroke: var(--ui-primary);
  stroke-width: 2;
}
.node {
  position: relative;
  z-index: 1;
  background: white;
  display: block;
  width: 100%;
  border: 1px solid var(--ui-border-accented);
  border-radius: 9px;
  box-shadow: 0 1px 2px #00000008;
  text-align: left;
  overflow: hidden;
}
.dark .node,
.dark .tools {
  background: var(--ui-bg-muted);
}
.node:hover,
.node:focus-visible {
  border-color: var(--ui-primary);
}
.node + .node {
  margin-top: 14px;
}
.node-heading {
  display: flex;
  align-items: center;
  gap: 9px;
  border-bottom: 1px solid var(--ui-border);
  padding: 11px 14px;
  white-space: nowrap;
  min-height: 44px;
}
.rows {
  display: grid;
  gap: 8px;
  padding: 13px 14px;
}
.field {
  display: grid;
  grid-template-columns: 16px auto 1fr;
  gap: 8px;
  align-items: center;
  font-size: 12px;
}
.tools {
  position: absolute;
  z-index: 2;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  display: flex;
  gap: 3px;
  padding: 5px;
  background: white;
  box-shadow: 0 4px 14px #0002;
  border: 1px solid var(--ui-border-accented);
  border-radius: 12px;
}
@container (max-width:939px) {
  .board {
    grid-template-columns: 1fr;
    min-width: 0;
    padding: 12px 12px 82px;
    gap: 14px;
  }
  .links {
    display: none;
  }
  .lane {
    padding: 10px;
  }
  .node-heading,
  .rows {
    padding: 10px;
  }
  .field {
    font-size: 12px;
  }
}
@keyframes iris-block {
  from {
    opacity: 0;
  }
}
@keyframes iris-connect {
  from {
    stroke-dashoffset: var(--direction, 1);
  }
  to {
    stroke-dashoffset: 0;
  }
}
.board.motion-enabled {
  .node {
    animation: iris-block 160ms ease-out calc(24ms * var(--position)) backwards;
    transition:
      border-color 150ms ease,
      box-shadow 150ms ease;
  }
  .node:hover,
  .node:focus-visible {
    box-shadow: 0 3px 12px #00000012;
  }
  .links path {
    transition: stroke 140ms ease;
  }
  .links .lit {
    stroke-dasharray: 1;
    animation: iris-connect 230ms cubic-bezier(0.2, 0.75, 0.2, 1) both;
  }
  .links .reverse {
    --direction: -1;
  }
}
</style>
