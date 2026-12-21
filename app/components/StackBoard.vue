<script setup lang="ts">
import { localTime } from "~/utils/time.mjs";
import type { ConsoleState, Resource } from "~~/shared/console";
import { useResizeObserver } from "@vueuse/core";
const { motion } = useMotionPreference();
const props = defineProps<{
  state: Pick<ConsoleState, "resources" | "loadedAt">;
  destinations?: string[];
  canViewCompute?: boolean;
}>();
const emit = defineEmits<{ inspect: []; navigate: [destination: string] }>();
const compute = { id: "compute", label: "View compute" };
const shared = { id: "resources", label: "View shared resources" };
const routes: Record<string, { id: string; label: string }[]> = {
  "notarydash-web": [{ id: "runtime-web", label: "View web service" }],
  "notarydash-www": [compute],
  "notarydash-cloudflared": [compute],
  "nd-dev-arm64": [compute],
  "notarydash-queue": [{ id: "runtime-workers", label: "View worker pools" }],
  "notarydash-scheduler": [
    { id: "runtime-schedules", label: "View schedules" },
  ],
  "notarydash-migrate": [{ id: "jobs", label: "View jobs" }],
  "notarydash-prod": [{ id: "databases", label: "View databases" }, shared],
  "notarydash-cache": [{ id: "cache", label: "View cache" }, shared],
  "notarydash-storage": [{ id: "buckets", label: "View buckets" }, shared],
  "notarydash-reverb": [{ id: "realtime", label: "View WebSockets" }, shared],
};
const destinations = computed(() =>
  selectedId.value
    ? (routes[selectedId.value] ?? []).filter(({ id }) =>
        props.destinations?.includes(id),
      )
    : [],
);
interface StackSlot {
  label: string;
  icon: string;
  row: Resource;
  provider: string;
  status: "Healthy" | "Idle" | "Stopped" | "Unknown";
  purpose: string;
  count: string;
}
const slotId = (row: Resource) => row.slot || row.id;
const selectedId = ref<string>();
const selected = computed(() =>
  slots.value.find((item) => slotId(item.row) === selectedId.value),
);
const open = ref(false);
const specs = ref(false);
const finder = useTemplateRef("finder");
const opener = useDialogOpener();
const definitions: [string, string, string, string, string][] = [
  [
    "Application",
    "server-stack",
    "web",
    "Cloud Run",
    "Handles requests from people using NotaryDash.",
  ],
  ["Website", "globe-alt", "www", "Cloud Run", "Serves the public website."],
  [
    "WebSockets",
    "radio",
    "reverb",
    "Reverb",
    "Sends live updates to people using the app.",
  ],
  [
    "Queue workers",
    "queue-list",
    "queue",
    "Horizon",
    "Process background tasks while the app handles requests.",
  ],
  [
    "Scheduler",
    "clock",
    "scheduler",
    "Laravel",
    "Starts recurring tasks at their scheduled times.",
  ],
  [
    "Job runners",
    "document-text",
    "migrate",
    "Cloud Run Jobs",
    "Run one-off tasks on demand. An idle job is waiting to be started.",
  ],
  [
    "Database",
    "circle-stack",
    "prod",
    "MySQL 8.4",
    "Stores the application’s records.",
  ],
  [
    "Key-value store",
    "bolt",
    "cache",
    "Valkey",
    "Keeps frequently used data ready for quick access.",
  ],
  [
    "Storage buckets",
    "archive-box",
    "storage",
    "Amazon S3",
    "Store files used by the app.",
  ],
  [
    "Tunnel",
    "cloud",
    "cloudflared",
    "Cloudflare",
    "Provides a private route between the app and Cloudflare.",
  ],
  [
    "Load balancer",
    "square-3-stack-3d",
    "ilb",
    "Internal HTTP",
    "Routes incoming requests to the right service.",
  ],
  [
    "ARM worker",
    "server",
    "nd-dev-arm64",
    "Compute Engine",
    "Runs development tasks on a virtual machine.",
  ],
];
const slots = computed<StackSlot[]>(() =>
  definitions.flatMap(([label, icon, suffix, provider, purpose]) => {
    const row = props.state.resources.find(
      (item) =>
        slotId(item) ===
        (suffix.startsWith("nd-") ? suffix : "notarydash-" + suffix),
    );
    if (!row) return [];
    const units = row.health?.units;
    const status =
      row.raw && "status" in row.raw && row.raw.status === "Stopped"
        ? "Stopped"
        : (row.health?.status ?? "Unknown");
    return [
      {
        label,
        icon,
        row,
        provider: row.provider || provider,
        purpose,
        status,
        count:
          units == null || !row.health
            ? "Count unavailable"
            : units + " " + row.health.unit + (units === 1 ? "" : "s"),
      },
    ];
  }),
);
const totals = computed(() =>
  (["Healthy", "Idle", "Stopped", "Unknown"] as const)
    .map((status) => ({
      status,
      count: slots.value.filter((slot) => slot.status === status).length,
    }))
    .filter((group) => group.count),
);
function inspect(slot: StackSlot, target: EventTarget | null) {
  opener.remember(target);
  emit("inspect");
  selectedId.value = slotId(slot.row);
  open.value = true;
}

const groups: [string, string, string[]][] = [
  ["Network", "globe-alt", ["ilb", "cloudflared", "www"]],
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
const resourceMenu = computed(() =>
  lanes.value.map((lane) => [
    { label: lane.name, type: "label" as const },
    ...lane.nodes.map((slot) => ({
      label: slot.label,
      icon: "i-heroicons-" + slot.icon,
      onSelect: () => inspect(slot, finder.value?.$el),
    })),
  ]),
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
watch([lanes, specs], () => nextTick(draw), { immediate: true });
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
    ],
    "notarydash-cache": [
      ["bolt", "Engine", provider],
      ["cube", "Node", "standard-small"],
      ["square-3-stack-3d", "Topology", count],
      ["server", "Replicas", "0"],
    ],
    "notarydash-migrate": [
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
  return details[slotId(row)] || (row.cpu && row.memory ? lane : []);
}
</script>
<template>
  <UEmpty
    v-if="!slots.length"
    icon="i-heroicons-lock-closed"
    description="No stack resources are visible with these permissions."
  />
  <section v-else aria-label="Application stack" class="mb-6">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="font-semibold text-highlighted">Application stack</h2>
        <p class="mt-1 text-sm text-muted">
          {{
            totals
              .map(({ count, status }) => count + " " + status.toLowerCase())
              .join(" · ")
          }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <USwitch v-model="specs" size="sm" label="Show specifications" />
        <UDropdownMenu :items="resourceMenu" :content="{ align: 'end' }">
          <UButton
            ref="finder"
            variant="outline"
            color="neutral"
            icon="i-heroicons-magnifying-glass"
            trailing-icon="i-heroicons-chevron-down"
            >Find a resource</UButton
          >
        </UDropdownMenu>
      </div>
    </div>
    <div class="canvas">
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
        <section v-for="lane in lanes" :key="lane.name" class="lane tint">
          <h3
            class="flex justify-between items-center text-sm font-medium mb-3 px-1"
          >
            <span class="flex items-center gap-2">
              <UIcon :name="'i-heroicons-' + lane.icon" class="size-4" />
              {{ lane.name }}
            </span>
            <UBadge size="sm" color="neutral" variant="soft">{{
              lane.nodes.length
            }}</UBadge>
          </h3>
          <UButton
            variant="ghost"
            color="neutral"
            v-for="(slot, position) in lane.nodes"
            :style="{ '--position': position }"
            :key="slotId(slot.row)"
            :data-node="slotId(slot.row)"
            class="node p-0 font-normal"
            aria-haspopup="dialog"
            @click="inspect(slot, $event.currentTarget)"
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
              }}</strong>
              <UIcon
                name="i-heroicons-chevron-right"
                class="ms-auto size-4 text-muted shrink-0"
              />
            </span>
            <span class="node-state">
              <span class="inline-flex items-center gap-1.5">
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
                />{{ slot.status }}
              </span>
              <span class="text-muted">{{ slot.count }}</span>
            </span>
            <span v-if="specs" class="rows">
              <span class="text-muted text-xs">{{ slot.provider }}</span>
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
            </span>
          </UButton>
        </section>
      </div>
    </div>
  </section>
  <USlideover
    v-model:open="open"
    :title="selected?.label"
    :description="selected?.purpose"
    :content="opener.content"
    :ui="{ content: 'max-w-lg' }"
  >
    <template #body>
      <div v-if="selected" class="space-y-5 text-sm">
        <UCard variant="subtle">
          <dl class="grid grid-cols-2 gap-x-3 gap-y-2">
            <dt class="text-muted">Simulated status</dt>
            <dd>{{ selected.status }}</dd>
            <template v-if="state.loadedAt">
              <dt class="text-muted">As of</dt>
              <dd>{{ localTime(state.loadedAt, { seconds: true }) }}</dd>
            </template>
            <dt class="text-muted">Capacity</dt>
            <dd>{{ selected.count }}</dd>
            <dt class="text-muted">Resource</dt>
            <dd class="wrap-anywhere">{{ selected.row.id }}</dd>
            <template v-for="[, label, value] in fields(selected)" :key="label">
              <dt class="text-muted">{{ label }}</dt>
              <dd class="wrap-anywhere">{{ value }}</dd>
            </template>
          </dl>
        </UCard>
        <p class="text-muted">{{ selected.row.detail }}</p>
        <UButton
          v-if="canViewCompute && selected.row.cpu"
          to="#services"
          external
          @click="open = false"
          >View services</UButton
        >
        <div v-if="destinations.length" class="flex flex-wrap gap-2">
          <UButton
            v-for="(destination, index) in destinations"
            :key="destination.id"
            :variant="index === 0 ? 'solid' : 'outline'"
            :color="index === 0 ? 'primary' : 'neutral'"
            @click="
              open = false;
              emit('navigate', destination.id);
            "
            >{{ destination.label }}</UButton
          >
        </div>
        <ResourceJson
          v-if="open"
          :key="slotId(selected.row)"
          :value="selected.row.raw ?? selected.row"
          :source="
            selected.row.path
              ? 'GET ' + selected.row.path
              : selected.row.raw
                ? 'Simulated resource'
                : 'Local configuration only · No provider response'
          "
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
  padding: 20px;
  isolation: isolate;
}
.lane {
  border-radius: 12px;
  padding: 14px;
}
.lane h3,
.node-heading > :first-child {
  color: var(--tint);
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
.dark .node {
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
  padding: 10px 14px 5px;
  white-space: normal;
  min-height: 44px;
}
.node-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 0.8125rem;
  padding: 0 14px 12px;
}
.rows {
  border-top: 1px solid var(--ui-border);
  display: grid;
  gap: 8px;
  padding: 13px 14px;
}
.field {
  display: grid;
  grid-template-columns: 16px auto minmax(0, 1fr);
  overflow-wrap: anywhere;
  gap: 8px;
  align-items: center;
  font-size: 12px;
}
@container (max-width:939px) {
  .board {
    grid-template-columns: 1fr;
    min-width: 0;
    padding: 12px;
    gap: 14px;
  }
  .links {
    display: none;
  }
  .lane {
    padding: 10px;
  }
  .node-heading {
    padding: 8px 10px 5px;
  }
  .node-state {
    padding: 0 10px 10px;
  }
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
