<script setup lang="ts">
import signalLight from "~/assets/iris.svg?url";
import signalDark from "~/assets/iris-dark.svg?url";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import type { AccessPolicy, ConsoleChange } from "~~/shared/console";

const { sounds, audioError, temporary, setSounds, prepare, play } =
  useFeedback();
const {
  state,
  qa,
  enterQa,
  exitQa,
  busy,
  locked,
  error,
  can,
  refresh,
  submit,
  logout,
  start,
} = useConsoleSession(prepare);
const { page, title, items } = useWorkspaceNav(state);
const { motion, preference } = useMotionPreference();
const motionOptions = [
  { label: "Follow system", value: "system" },
  { label: "Standard", value: "standard" },
  { label: "Reduced", value: "reduce" },
];
const loginUrl = ["localhost", "127.0.0.1"].includes(location.hostname)
  ? "http://localhost:4786/api/google/login"
  : "https://iris.notarydash.com/api/google/login";
const colorMode = useColorMode();
const signal = computed(() =>
  colorMode.value === "dark" ? signalDark : signalLight,
);
useHead({ link: [{ rel: "icon", type: "image/svg+xml", href: signal }] });
const sandboxHashes = ["#sandbox", "#sandbox/compute", "#sandbox/compute-settings", "#sandbox/jobs"];
const sandbox = ref(sandboxHashes.includes(location.hash));
const sandboxDestination = ref(location.hash.split("/")[1]);
const sandboxReturn = ref("#overview");
useEventListener(window, "hashchange", (event) => {
  if (sandboxHashes.includes(location.hash) && !sandbox.value)
    sandboxReturn.value = new URL(event.oldURL).hash || "#overview";
  sandbox.value = sandboxHashes.includes(location.hash);
  sandboxDestination.value = location.hash.split("/")[1];
});
const wide = useMediaQuery("(min-width: 1024px)");
const reviewDialog = useTemplateRef("reviewDialog");
const currentNav = computed(() => items.value.find((item) => item.active));
const accessState = computed(() => {
  const data = state.value;
  if (!data?.users || !data.sets || !data.catalog) return null;
  return {
    ...data,
    users: data.users,
    sets: data.sets,
    catalog: data.catalog,
  } satisfies AccessPolicy;
});
const identity = computed(() => {
  const data = state.value;
  if (!data?.google) return "us-west1";
  return [
    data.users?.[0]?.email,
    "Web only",
    data.expires &&
      "Session expires " + new Date(data.expires).toLocaleTimeString(),
  ]
    .filter(Boolean)
    .join(" · ");
});
const mode = computed(() =>
  state.value?.google || state.value?.iamMode === "google"
    ? "Google sign-in"
    : "Simulation",
);
function act(input: ConsoleChange) {
  reviewDialog.value?.review(input);
}
watch(page, () => {
  // A lost session can also remove the active route. Keep the recovery prompt.
  if (state.value) error.value = "";
});
</script>
<template>
  <UHeader
    v-if="state"
    :toggle="false"
    title="Iris"
    :ui="{
      root: 'relative h-auto bg-white dark:bg-default z-20',
      container: 'max-w-none py-3 px-4 sm:px-7 lg:px-7 flex-wrap',
      left: 'gap-2 lg:flex-none',
      right: 'gap-2 flex-wrap justify-end max-sm:contents',
    }"
  >
    <template #left>
      <ULink
        to="#overview"
        external
        class="flex items-center gap-2 text-xl tracking-tight text-highlighted font-semibold"
        aria-label="Iris overview"
      >
        <UAvatar :src="signal" alt="" size="xl" class="bg-transparent" />
        Iris
      </ULink>
    </template>
    <template #right>
      <UBadge
        v-if="state"
        color="neutral"
        variant="soft"
        class="inline-flex me-1"
        >{{ sandbox ? "Simulation" : mode }}</UBadge
      >
      <UDropdownMenu
        v-if="state.google || qa"
        :items="[{ label: 'Sign out', disabled: busy, onSelect: logout }]"
      >
        <UButton
          color="neutral"
          variant="ghost"
          trailing-icon="i-heroicons-chevron-down"
          aria-label="Account"
          >Account</UButton
        >
      </UDropdownMenu>
      <div
        class="flex flex-wrap items-center gap-2 max-sm:order-last max-sm:basis-full"
      >
        <USelect
          v-if="state && !state.google && !sandbox"
          :aria-label="qa ? 'Simulation role' : 'Demo identity'"
          class="min-w-0 max-sm:flex-1 max-sm:min-w-36 sm:w-44"
          :model-value="state.actor"
          :items="state.identities"
          value-key="id"
          label-key="name"
          :disabled="busy"
          @update:model-value="refresh"
        />
        <UButton v-if="state.google" :loading="busy" @click="enterQa"
          >Open full console → QA as Admin</UButton
        >
        <UButton v-if="qa" :loading="busy" @click="exitQa">Exit QA</UButton>
      </div>
      <UButton
        v-if="state"
        :to="sandbox ? sandboxReturn : '#sandbox'"
        external
        variant="outline"
        >{{ sandbox ? "Leave sandbox" : "Open sandbox" }}</UButton
      >
      <div class="flex items-center gap-1 max-sm:ms-auto">
        <UTooltip v-if="state" text="Refresh">
          <UButton
            variant="ghost"
            color="neutral"
            icon="i-heroicons-arrow-path"
            aria-label="Refresh"
            :loading="busy"
            :disabled="busy"
            @click="refresh(state.actor)"
          />
        </UTooltip>
        <UTooltip
          :text="sounds ? 'Mute interface sounds' : 'Enable interface sounds'"
        >
          <UButton
            variant="ghost"
            color="neutral"
            :icon="
              sounds ? 'i-heroicons-speaker-wave' : 'i-heroicons-speaker-x-mark'
            "
            aria-label="Interface sounds"
            :aria-pressed="sounds"
            @click="setSounds(!sounds)"
          />
        </UTooltip>
        <UTooltip text="Toggle color mode"
          ><UColorModeButton aria-label="Toggle color mode"
        /></UTooltip>
      </div>
    </template>
  </UHeader>
  <UMain
    v-if="!state"
    class="login-surface grid min-h-svh place-items-center p-5"
  >
    <UCard
      v-if="locked"
      class="w-full max-w-sm shadow-xl shadow-violet-900/10"
      :ui="{ body: 'p-7 sm:p-9' }"
    >
      <div class="flex gap-2 items-center">
        <UAvatar :src="signal" alt="" size="3xl" class="bg-transparent" />
        <h1 class="text-4xl tracking-tight font-semibold text-highlighted">
          Iris
        </h1>
      </div>
      <p class="text-muted mt-2 mb-6">Sign in to your NotaryDash workspace.</p>
      <UAlert v-if="error" color="error" :title="error" class="mb-4" />
      <UButton
        block
        size="xl"
        variant="solid"
        external
        :to="loginUrl"
        trailing-icon="i-heroicons-arrow-right"
        >Continue with Google</UButton
      >

      <p class="text-xs text-muted mt-5">
        Google sign-in shares your identity and email only. It grants no cloud
        permissions. Open the sandbox after signing in to explore simulated
        infrastructure.
      </p>
    </UCard>
    <UAlert
      v-else-if="error"
      color="error"
      :title="error"
      :actions="[{ label: 'Retry', onClick: start }]"
    />
    <UEmpty v-else role="status" title="Loading Iris…" variant="naked" />
  </UMain>
  <SandboxWorkspace v-else-if="sandbox" :initial-view="sandboxDestination" :actor="qa ? 'google' : state.actor" />
  <UDashboardGroup
    v-else
    :persistent="false"
    unit="px"
    class="static overflow-visible flex-col lg:flex-row min-h-[calc(100svh-60px)]"
  >
    <UDashboardSidebar
      v-if="wide"
      :default-size="215"
      :min-size="215"
      :max-size="215"
      :toggle="false"
      :ui="{
        root: 'bg-white dark:bg-default min-h-0',
        header: 'h-auto pt-6 pb-4 px-5',
        body: 'px-4 gap-6 overflow-visible',
      }"
    >
      <template #header>
        <div>
          <p class="text-xs text-muted mb-1">Workspace</p>
          <strong class="text-base text-highlighted">NotaryDash</strong>
        </div>
      </template>
      <UNavigationMenu
        :items="items"
        aria-label="Workspace"
        orientation="vertical"
        :ui="{ link: 'px-3 py-2.5 gap-3', list: 'space-y-1' }"
      />
      <USeparator />
      <div class="text-xs text-muted px-1">
        Google Cloud
        <p class="mt-1 text-highlighted">notarydash · us-west1</p>
      </div>
    </UDashboardSidebar>
    <UNavigationMenu
      v-else
      aria-label="Workspace"
      class="bg-white dark:bg-default border-b border-default px-4 sm:px-8 py-3"
    >
      <template #list-leading>
        <UDropdownMenu
          :items="items.map(({ ui, ...item }) => item)"
          :content="{ align: 'start' }"
          :external-icon="false"
        >
          <UButton
            color="neutral"
            variant="outline"
            :icon="currentNav?.icon"
            trailing-icon="i-heroicons-chevron-down"
            aria-label="Workspace navigation"
          >
            {{ currentNav?.label }}
          </UButton>
        </UDropdownMenu>
      </template>
    </UNavigationMenu>
    <UDashboardPanel class="min-h-0">
      <UMain class="min-w-0 w-full max-w-[1350px] mx-auto p-4 sm:p-8 xl:px-11">
        <UPageHeader
          :ui="{
            root: 'pt-0 pb-6 border-none',
            wrapper: 'flex-row flex-wrap items-center gap-3',
            title:
              'flex items-center gap-3 text-3xl sm:text-3xl font-semibold tracking-tight',
            description: 'mt-2 text-xs wrap-anywhere',
            links: 'sm:ms-auto',
          }"
        >
          <template #title>
            {{ title }}
          </template>
          <template #description>{{ identity }}</template>
          <template v-if="page === 'overview' && can('releases.read')" #links>
            <UButton
              to="#releases"
              external
              trailing-icon="i-heroicons-arrow-right"
              >Review releases</UButton
            >
          </template>
        </UPageHeader>
        <UAlert
          v-if="error"
          color="error"
          variant="soft"
          :title="error"
          class="mb-4"
          close
          @update:open="error = ''"
        />
        <UAlert
          v-if="audioError"
          :title="audioError"
          class="mb-4"
          color="warning"
          close
          @update:open="audioError = ''"
        />
        <div :key="page + state.actor" class="workspace-view">
          <template v-if="page === 'overview'">
            <LiveJobs v-if="state.google && !qa" class="mb-5" />
            <UCard v-if="state.google" class="mb-5"
              ><h2 class="text-xl font-semibold">
                Explore the operations sandbox
              </h2>
              <p class="text-muted mt-2 mb-4">
                Open the full console as QA Admin to explore the simulated
                stack, or use the sandbox to choose a role and environment. Your
                Google sign-in grants no cloud access.
              </p>
              <UButton to="#sandbox/compute" external variant="outline">Explore Compute</UButton>
            </UCard>
            <StackBoard v-else :state="state" @inspect="play('inspect')" />
            <Releases
              v-if="can('releases.read')"
              compact
              :state="state"
              :busy="busy"
            />
          </template>
          <LazyMonitoring v-else-if="page === 'monitoring'" :state="state" />
          <Releases
            v-else-if="page === 'releases'"
            :state="state"
            :busy="busy"
            @action="act"
          />
          <LazyAccess
            v-else-if="page === 'access' && accessState"
            :state="accessState"
            :busy="busy"
            @action="act"
          />
          <LazyAudit
            v-else-if="page === 'audit' && state.audit"
            :entries="state.audit"
          />
          <LazyOperations
            v-else-if="
              page === 'services' ||
              page === 'jobs' ||
              page === 'logs' ||
              page === 'storage' ||
              page === 'settings'
            "
            :page="page"
            :state="state"
            :busy="busy"
            @action="act"
            @refresh="refresh(state.actor)"
          />
          <UAlert
            v-else
            color="error"
            title="This view is unavailable for your session."
          />
          <template v-if="page === 'settings'">
            <UCard class="mt-4">
              <div
                class="flex flex-wrap items-center justify-between gap-2 mb-4"
              >
                <h2 class="font-semibold">Interface feedback</h2>
                <UBadge variant="outline" color="neutral"
                  >{{
                    motion === "reduce" ? "Reduced motion" : "Standard motion"
                  }}
                  ·
                  {{ preference === "system" ? "System" : "Override" }}</UBadge
                >
              </div>
              <div class="flex flex-wrap gap-4 items-center justify-between">
                <UFormField
                  label="Motion"
                  description="Control animations in this browser."
                  class="basis-full"
                >
                  <USelect
                    v-model="preference"
                    :items="motionOptions"
                    aria-label="Motion"
                    class="mt-2 w-48"
                  />
                </UFormField>
                <USwitch
                  :model-value="sounds"
                  label="Interface sounds"
                  description="Play a short cue when you open a resource or finish a change."
                  @update:model-value="setSounds"
                />
                <UButton
                  variant="outline"
                  color="neutral"
                  icon="i-heroicons-speaker-wave"
                  :disabled="!sounds"
                  @click="play('success')"
                  >Play sample</UButton
                >
              </div>
              <p v-if="temporary" class="mt-2 text-xs text-muted">
                Browser storage is unavailable. This preference lasts until
                reload.
              </p>
            </UCard>
            <LazyIamCheck v-if="!state.google" :state="state" />
            <UCard class="mt-4">
              <h2 class="font-semibold mb-3">Effective permissions</h2>
              <div class="flex flex-wrap gap-2">
                <UBadge
                  v-for="key in state.permissions"
                  :key="key"
                  color="neutral"
                  variant="outline"
                  ><PermissionHelp
                    :permission="key"
                    :description="state.permissionHelp?.[key]"
                    ><code>{{ key }}</code></PermissionHelp
                  ></UBadge
                >
                <UEmpty
                  v-if="!state.permissions.length"
                  variant="naked"
                  description="No effective permissions."
                />
              </div>
            </UCard>
          </template>
        </div>
      </UMain>
    </UDashboardPanel>
    <ActionReview
      :key="page + state.actor"
      ref="reviewDialog"
      :state="state"
      :busy="busy"
      @confirm="submit"
    />
  </UDashboardGroup>
</template>
