<script setup lang="ts">
import { age, localTime } from "~/utils/time.mjs";
import type { ConsoleState } from "~~/shared/console";

type Request = {
  id: string;
  kind: "update" | "add";
  secret: string;
  tier: "config" | "secret";
  baseVersion: number;
  services: string[];
  reason: string;
  requester: string;
  status: string;
  created: string;
  expires: string;
  notified: string;
  proposed?: string;
  values?: { current: string; proposed: string };
  decidedBy?: string;
  decided?: string;
  note?: string;
  appliedVersion?: number;
};
type Listing = {
  requests: Request[];
  secrets: { id: string; tier: string; version: number | null }[];
  targets: string[];
  approver: boolean;
  // Live (signed Google session) listings carry the account's own rights.
  live?: boolean;
  enabled?: boolean;
  me?: string;
  requester?: boolean;
  checkedAt?: string;
  unreadable?: number;
};

const props = defineProps<{ state: ConsoleState }>();
const emit = defineEmits<{ refresh: [] }>();
const data = ref<Listing | null>(null);
const error = ref("");
const busy = ref(false);
const can = (key: string) => props.state.permissions.includes(key);
const live = computed(() => Boolean(data.value?.live));
const canRequest = computed(() =>
  live.value ? Boolean(data.value?.requester) : can("secrets.request"),
);
const me = computed(() => data.value?.me ?? props.state.actor);

async function api<T>(path = "", body?: object): Promise<T> {
  const headers: Record<string, string> = {
    "X-Iris-Demo-Actor": props.state.actor,
  };
  if (props.state.preview) headers["X-Iris-Preview"] = "isolated";
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["If-Match"] = String(props.state.version);
  }
  const response = await fetch("/api/secret-requests" + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || "Request failed");
  return result;
}
async function load() {
  try {
    data.value = await api<Listing>();
    error.value = "";
  } catch (cause) {
    error.value = (cause as Error).message;
  }
}
onMounted(load);

const statusColor = (status: string) =>
  status === "Pending" || status === "Applying"
    ? "warning"
    : status === "Approved"
      ? "success"
      : status === "Denied" || status === "Unknown"
        ? "error"
        : "neutral";
const when = (iso: string) => localTime(iso);
const columns = [
  { accessorKey: "secret", header: "Secret" },
  { accessorKey: "requester", header: "Requested by" },
  { accessorKey: "status", header: "Status" },
  { id: "actions", header: "" },
];

// New request
const composing = ref(false);
const draft = reactive({
  kind: "update" as "update" | "add",
  secret: "",
  name: "",
  tier: "config",
  value: "",
  services: [] as string[],
  reason: "",
});
const kinds = [
  { label: "Update an existing value", value: "update" },
  { label: "Add a new key", value: "add" },
];
const tiers = [
  { label: "Config (visible to approvers)", value: "config" },
  { label: "Secret (fingerprint only)", value: "secret" },
];
const secretItems = computed(
  () =>
    data.value?.secrets
      // Live updates cover config-tier keys; secret-tier keys change in Secret Manager.
      .filter((item) => !live.value || (item.tier === "config" && item.version))
      .map((item) => ({
        label: item.id + " · " + item.tier + " · v" + (item.version ?? "?"),
        value: item.id,
      })) ?? [],
);
function compose() {
  Object.assign(draft, {
    kind: "update",
    secret: "",
    name: "notarydash-prod-cfg-",
    tier: "config",
    value: "",
    services: [],
    reason: "",
  });
  error.value = "";
  composing.value = true;
}
async function submit() {
  busy.value = true;
  try {
    const target = data.value?.secrets.find((item) => item.id === draft.secret);
    await api(
      "",
      draft.kind === "update"
        ? {
            kind: "update",
            secret: draft.secret,
            baseVersion: target?.version ?? 0,
            value: draft.value,
            reason: draft.reason,
          }
        : {
            kind: "add",
            secret: draft.name.trim(),
            tier: draft.tier,
            value: draft.value,
            services: draft.services,
            reason: draft.reason,
          },
    );
    composing.value = false;
    emit("refresh");
    await load();
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    busy.value = false;
  }
}

// Review
const reviewing = ref<Request | null>(null);
// The request under review is part of the URL: #requests/<id>.
const routeItem = useRouteItem();
watch(reviewing, (item) => (routeItem.value = item?.id ?? ""));
watch(
  [routeItem, data],
  () => {
    const item = data.value?.requests.find((entry) => entry.id === routeItem.value);
    // review() loads the request's values; a refresh of the same item keeps the open draft.
    if (!item) reviewing.value = null;
    else if (reviewing.value?.id !== item.id) review(item);
  },
  { immediate: true },
);
const note = ref("");
const own = computed(() => reviewing.value?.requester === me.value);
async function review(item: Request) {
  reviewing.value = item;
  note.value = "";
  error.value = "";
  // Live listings carry no values; approvers fetch them for one request at a time.
  if (live.value)
    try {
      reviewing.value = await api<Request>("/" + item.id);
    } catch (cause) {
      error.value = (cause as Error).message;
    }
}
async function decide(decision: "approve" | "deny") {
  if (!reviewing.value) return;
  busy.value = true;
  try {
    await api("/" + reviewing.value.id + "/" + decision, {
      ...(note.value.trim() && { note: note.value.trim() }),
      ...(decision === "approve" && { confirm: true }),
    });
    reviewing.value = null;
    emit("refresh");
    await load();
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UCard>
    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
      <div>
        <h2 class="text-base font-semibold">Secret change requests</h2>
        <p class="text-sm text-muted">
          Changes wait for approval. Approvers see config values; secret-tier
          values show only a fingerprint.
          <template v-if="live">
            Approval writes a new Secret Manager version; rolling it out to
            services is a separate release.
          </template>
        </p>
        <p v-if="data?.checkedAt" class="text-xs text-muted">
          Versions as of {{ when(data.checkedAt) }} ({{ age(data.checkedAt) }})
        </p>
      </div>
      <div class="flex gap-2">
        <UButton
          v-if="live && data?.enabled !== false"
          variant="ghost"
          color="neutral"
          icon="i-heroicons-arrow-path"
          aria-label="Refresh requests"
          @click="load"
        />
        <UButton
          v-if="canRequest && data?.requests.length"
          icon="i-heroicons-plus"
          @click="compose"
          >New request</UButton
        >
      </div>
    </div>
    <UAlert
      v-if="data?.unreadable"
      color="warning"
      :title="
        data.unreadable +
        ' secret versions could not be read. Check the writer account IAM.'
      "
      class="mb-4"
    />
    <UAlert
      v-if="data?.enabled === false"
      color="neutral"
      title="Change requests are not configured on this server."
      class="mb-4"
    />
    <UAlert
      v-if="error && !composing && !reviewing"
      color="error"
      :title="error"
      class="mb-4"
    />
    <!-- With nothing to list, starting a request is the page's one job. -->
    <UEmpty
      v-if="data && data.enabled !== false && !data.requests.length"
      variant="naked"
      icon="i-heroicons-inbox"
      title="No requests yet"
      :description="
        canRequest
          ? 'Ask for a secret or config change. It applies once an approver signs off.'
          : undefined
      "
      :actions="
        canRequest
          ? [
              {
                label: 'New request',
                icon: 'i-heroicons-plus',
                color: 'primary',
                variant: 'solid',
                size: 'lg',
                onClick: compose,
              },
            ]
          : undefined
      "
    />
    <UTable
      v-else-if="data && data.requests.length"
      :data="data.requests"
      :columns="columns"
      class="iris-table"
    >
      <template #secret-cell="{ row: { original: item } }">
        <p class="font-medium wrap-anywhere">{{ item.secret }}</p>
        <p class="text-sm text-muted whitespace-normal">
          {{ item.kind === "add" ? "Add" : "Update from v" + item.baseVersion }}
          · {{ item.tier }} · {{ item.reason }}
        </p>
      </template>
      <template #requester-cell="{ row: { original: item } }">
        <p>{{ item.requester }}</p>
        <p class="text-xs text-muted">{{ when(item.created) }}</p>
      </template>
      <template #status-cell="{ row: { original: item } }">
        <UBadge :color="statusColor(item.status)" variant="subtle">{{
          item.status
        }}</UBadge>
        <p v-if="item.decidedBy" class="text-xs text-muted">
          by {{ item.decidedBy }}
          <template v-if="item.decided"> · {{ when(item.decided) }}</template>
        </p>
        <p v-if="item.appliedVersion" class="text-xs text-muted">
          Wrote v{{ item.appliedVersion }}
        </p>
      </template>
      <template #actions-cell="{ row: { original: item } }">
        <div class="text-right">
          <UButton
            v-if="data.approver && item.status === 'Pending'"
            variant="outline"
            :aria-label="'Review request for ' + item.secret"
            @click="review(item)"
            >Review</UButton
          >
        </div>
      </template>
    </UTable>
  </UCard>

  <UModal
    v-model:open="composing"
    title="New change request"
    :ui="{ body: 'space-y-4' }"
  >
    <template #body>
      <UAlert v-if="error" color="error" :title="error" />
      <UFormField label="Change">
        <USelect v-model="draft.kind" :items="kinds" class="w-full" />
      </UFormField>
      <UFormField v-if="draft.kind === 'update'" label="Secret">
        <USelect
          v-model="draft.secret"
          :items="secretItems"
          placeholder="Choose a secret"
          class="w-full"
        />
      </UFormField>
      <template v-else>
        <UFormField
          label="New secret name"
          :description="
            live
              ? 'Lowercase, starting with notarydash-prod-' +
                (draft.tier === 'config' ? 'cfg-' : 'sec-')
              : 'Lowercase, starting with notarydash-prod-'
          "
        >
          <UInput v-model="draft.name" class="w-full" />
        </UFormField>
        <UFormField label="Tier">
          <USelect v-model="draft.tier" :items="tiers" class="w-full" />
        </UFormField>
        <UFormField label="Services that get it">
          <UCheckboxGroup
            v-model="draft.services"
            :items="data?.targets ?? []"
          />
        </UFormField>
      </template>
      <UFormField
        label="New value"
        :description="live ? undefined : 'Use synthetic values in the sandbox.'"
      >
        <UTextarea v-model="draft.value" :rows="3" autoresize class="w-full" />
      </UFormField>
      <UFormField label="Reason">
        <UInput
          v-model="draft.reason"
          placeholder="Why this change"
          class="w-full"
        />
      </UFormField>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton variant="ghost" color="neutral" @click="composing = false"
          >Cancel</UButton
        >
        <UButton :loading="busy" @click="submit">Submit for approval</UButton>
      </div>
    </template>
  </UModal>

  <UModal
    :open="Boolean(reviewing)"
    title="Review change request"
    :ui="{ body: 'space-y-4' }"
    @update:open="(value) => !value && (reviewing = null)"
  >
    <template #body>
      <template v-if="reviewing">
        <UAlert v-if="error" color="error" :title="error" />
        <p class="font-semibold wrap-anywhere">{{ reviewing.secret }}</p>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt class="text-muted">Change</dt>
          <dd>
            {{
              reviewing.kind === "add"
                ? "Add new " + reviewing.tier + " key"
                : "Update from v" + reviewing.baseVersion
            }}
          </dd>
          <dt class="text-muted">Requested by</dt>
          <dd>{{ reviewing.requester }} · {{ when(reviewing.created) }}</dd>
          <dt class="text-muted">Reason</dt>
          <dd>{{ reviewing.reason }}</dd>
          <template v-if="reviewing.services.length">
            <dt class="text-muted">Services</dt>
            <dd>{{ reviewing.services.join(", ") }}</dd>
          </template>
          <dt class="text-muted">Expires</dt>
          <dd>{{ when(reviewing.expires) }}</dd>
          <dt class="text-muted">Notified</dt>
          <dd>{{ reviewing.notified }}</dd>
        </dl>
        <div v-if="reviewing.values" class="grid gap-3 sm:grid-cols-2">
          <UCard :ui="{ body: 'p-3 sm:p-3' }">
            <p class="text-xs text-muted mb-1">Current</p>
            <code class="text-sm whitespace-pre-wrap wrap-anywhere">{{
              reviewing.values.current || "(new key)"
            }}</code>
          </UCard>
          <UCard :ui="{ body: 'p-3 sm:p-3' }">
            <p class="text-xs text-muted mb-1">Proposed</p>
            <code class="text-sm whitespace-pre-wrap wrap-anywhere">{{
              reviewing.values.proposed
            }}</code>
          </UCard>
        </div>
        <p v-else class="text-sm">
          {{
            reviewing.tier === "secret"
              ? "Secret-tier value."
              : "Values unavailable."
          }}
          Proposed fingerprint:
          <code>{{ reviewing.proposed }}</code>
        </p>
        <UAlert
          v-if="own"
          color="warning"
          title="You cannot decide your own request."
        />
        <UFormField label="Note (optional)">
          <UInput v-model="note" class="w-full" />
        </UFormField>
      </template>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          color="error"
          variant="outline"
          :disabled="own"
          :loading="busy"
          @click="decide('deny')"
          >Deny</UButton
        >
        <UButton
          color="success"
          :disabled="own"
          :loading="busy"
          @click="decide('approve')"
          >Approve and apply</UButton
        >
      </div>
    </template>
  </UModal>
</template>
