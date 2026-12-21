<script setup lang="ts">
import { localTime } from "~/utils/time.mjs";
import signalLight from "~/assets/iris.svg?url";
import signalDark from "~/assets/iris-dark.svg?url";
import {
  useDraggable,
  useEventListener,
  useMediaQuery,
  useWindowScroll,
  useWindowSize,
} from "@vueuse/core";
import type { AccessPolicy, ConsoleChange } from "~~/shared/console";

const build = useRuntimeConfig().public;
const builtAt = localTime(String(build.buildTime));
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
const { page, title, items, grouped, dev } = useWorkspaceNav(
  state,
  computed(() => Boolean(state.value?.google || qa.value)),
);
const { motion, preference } = useMotionPreference();
const motionOptions = [
  { label: "Follow system", value: "system" },
  { label: "Standard", value: "standard" },
  { label: "Reduced", value: "reduce" },
];
const remember = ref(true);
const publicLogin = location.origin === "https://iris.notarydash.com";
const loginUrl = ["localhost", "127.0.0.1"].includes(location.hostname)
  ? "http://localhost:4786/api/google/login"
  : "https://iris.notarydash.com/api/google/login";
const colorMode = useColorMode();
const signal = computed(() =>
  colorMode.value === "dark" ? signalDark : signalLight,
);
useHead({ link: [{ rel: "icon", type: "image/svg+xml", href: signal }] });
const sandboxHashes = [
  "#sandbox",
  "#sandbox/compute",
  "#sandbox/compute-settings",
  "#sandbox/jobs",
];
const sandbox = ref(sandboxHashes.includes(location.hash));
const sandboxDestination = ref(location.hash.split("/")[1]);
const sandboxReturn = ref("#overview");
useEventListener(window, "hashchange", (event) => {
  if (sandboxHashes.includes(location.hash) && !sandbox.value)
    sandboxReturn.value = new URL(event.oldURL).hash || "#overview";
  sandbox.value = sandboxHashes.includes(location.hash);
  sandboxDestination.value = location.hash.split("/")[1];
});
function toggleDev() {
  dev.value = !dev.value;
  if (dev.value || page.value === "access") location.hash = "overview";
}
const wide = useMediaQuery("(min-width: 1024px)");
// The sandbox floats over the workspace: dragged by its title bar on wide
// screens, full screen below that. Position lasts for the page's lifetime.
const sandboxTitle = useTemplateRef("sandboxTitle");
const sandboxWindow = computed(() =>
  sandboxTitle.value?.closest<HTMLElement>('[data-slot="content"]'),
);
const sandboxWidth = Math.min(1152, window.innerWidth - 64);
const { x: sandboxX, y: sandboxY } = useDraggable(sandboxWindow, {
  handle: () => sandboxWindow.value?.querySelector<HTMLElement>('[data-slot="header"]'),
  initialValue: { x: (window.innerWidth - sandboxWidth) / 2, y: 80 },
  preventDefault: true,
  disabled: () => !wide.value,
  // It may hang off an edge, but 120px of title bar stays on screen, below the app header.
  onMove: (position) => {
    const width = sandboxWindow.value?.offsetWidth ?? 0;
    position.x = Math.min(Math.max(position.x, 120 - width), window.innerWidth - 120);
    position.y = Math.min(Math.max(position.y, 64), window.innerHeight - 48);
  },
});
// Narrow screens: full width under the header (two rows there, and it scrolls away).
const { y: pageScroll } = useWindowScroll();
const { width: viewportWidth } = useWindowSize();
watchEffect(() => {
  const element = sandboxWindow.value;
  if (!element) return;
  void pageScroll.value, viewportWidth.value;
  const headerBottom =
    document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  element.style.left = wide.value ? sandboxX.value + "px" : "";
  element.style.top =
    (wide.value ? sandboxY.value : Math.max(0, headerBottom)) + "px";
});
function closeSandbox() {
  location.hash = sandboxReturn.value;
}
const reviewDialog = useTemplateRef("reviewDialog");
const currentNav = computed(() => items.value.find((item) => item.active));

// Switching identity replaces the whole page, including the pressed button.
let focusAfterSwitch = false;
async function switchQa(changeMode: () => Promise<void>) {
  if (busy.value) return;
  focusAfterSwitch = true;
  await changeMode();
}
watch(
  [busy, sandbox],
  () => {
    if (!focusAfterSwitch || busy.value || (state.value && sandbox.value))
      return;
    focusAfterSwitch = false;
    const target =
      document.querySelector<HTMLElement>("main h1") ??
      document.querySelector<HTMLElement>("main [role='alert']");
    if (!target) return;
    target.tabIndex = -1;
    target.focus();
  },
  { flush: "post" },
);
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
  // The region already sits in the sidebar; only Google sessions have more to say.
  if (!data?.google) return "";
  return [
    data.expires &&
      "Session expires " + localTime(data.expires),
  ]
    .filter(Boolean)
    .join(" · ");
});
const account = computed(() => {
  const current = state.value;
  if (current?.account) return current.account;
  const user = current?.google ? current.users?.[0] : undefined;
  return user && { name: user.name, email: user.email, picture: undefined };
});
const accountItems = computed(() => [
  [
    {
      label: account.value?.name || "Google account",
      to: "#settings",
      external: true,
      description: account.value?.email,
      avatar: {
        src: account.value?.picture,
        alt: account.value?.name || "Google account",
      },
    },
  ],
  [
    {
      type: "checkbox" as const,
      label: "Interface sounds",
      icon: sounds.value
        ? "i-heroicons-speaker-wave"
        : "i-heroicons-speaker-x-mark",
      checked: sounds.value,
      onSelect: (event: Event) => event.preventDefault(),
      onUpdateChecked: (value: boolean) => setSounds(value),
    },
    {
      type: "checkbox" as const,
      label: "Dark mode",
      icon: colorMode.value === "dark" ? "i-heroicons-moon" : "i-heroicons-sun",
      checked: colorMode.value === "dark",
      onSelect: (event: Event) => event.preventDefault(),
      onUpdateChecked: (value: boolean) => {
        colorMode.preference = value ? "dark" : "light";
      },
    },
  ],
  [
    {
      label: "Sign out",
      icon: "i-heroicons-arrow-right-on-rectangle",
      disabled: busy.value,
      onSelect: logout,
    },
  ],
]);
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
      <div
        v-if="qa || (!state.google && !sandbox)"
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
        <UButton
          v-if="state.google"
          color="neutral"
          variant="ghost"
          :loading="busy"
          @click="switchQa(enterQa)"
          >Open QA as Admin</UButton
        >
        <UButton v-if="qa" :loading="busy" @click="switchQa(exitQa)"
          >Exit QA</UButton
        >
      </div>
      <UButton
        v-if="sandbox || !state.google"
        :to="sandbox ? sandboxReturn : '#sandbox'"
        external
        variant="outline"
        >{{ sandbox ? "Leave sandbox" : "Open sandbox" }}</UButton
      >
      <div class="flex items-center gap-1 max-sm:ms-auto">
        <UTooltip v-if="!sandbox" text="Refresh">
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
        <UDropdownMenu
          v-if="state.google || qa"
          :items="accountItems"
          :content="{ align: 'end' }"
          :ui="{
            content: 'w-64 max-w-[calc(100vw-1.5rem)]',
            itemDescription: 'truncate',
          }"
        >
          <UButton
            aria-label="Account"
            color="neutral"
            variant="ghost"
            class="rounded-full p-1"
          >
            <UAvatar
              :src="account?.picture"
              :alt="account?.name || 'Google account'"
              size="md"
              class="bg-primary/10 text-primary ring ring-default"
            />
          </UButton>
        </UDropdownMenu>
        <template v-else>
          <UTooltip
            :text="sounds ? 'Mute interface sounds' : 'Enable interface sounds'"
          >
            <UButton
              variant="ghost"
              color="neutral"
              :icon="
                sounds
                  ? 'i-heroicons-speaker-wave'
                  : 'i-heroicons-speaker-x-mark'
              "
              aria-label="Interface sounds"
              :aria-pressed="sounds"
              @click="setSounds(!sounds)"
            />
          </UTooltip>
          <UTooltip text="Toggle color mode"
            ><UColorModeButton aria-label="Toggle color mode"
          /></UTooltip>
        </template>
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
        :to="publicLogin && remember ? loginUrl + '?remember=1' : loginUrl"
        trailing-icon="i-heroicons-arrow-right"
        >Continue with Google</UButton
      >

      <UCheckbox
        v-if="publicLogin"
        v-model="remember"
        class="mt-4"
        label="Keep me signed in for 7 days"
        description="Use only on a private device."
      />
      <p class="text-xs text-muted mt-5">
        Google shares your name, email and profile photo. Sign-in grants no
        cloud permissions.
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
        :items="grouped"
        aria-label="Workspace"
        orientation="vertical"
        :ui="{ link: 'px-3 py-2.5 gap-3', list: 'space-y-1' }"
      />
      <USeparator />
      <div class="text-xs text-muted px-1">
        Google Cloud
        <p class="mt-1 text-highlighted">notarydash · us-west1</p>
        <p class="mt-3" :title="build.buildTime">
          Built {{ builtAt }} · {{ build.buildCommit }}
        </p>
      </div>
      <template #footer v-if="state.google"
        ><UButton
          icon="i-heroicons-command-line"
          :aria-pressed="dev"
          :variant="dev ? 'soft' : 'ghost'"
          color="neutral"
          @click="toggleDev"
          >Dev</UButton
        ></template
      >
    </UDashboardSidebar>
    <UNavigationMenu
      v-else
      aria-label="Workspace"
      class="bg-white dark:bg-default border-b border-default px-4 sm:px-8 py-3"
    >
      <template v-if="state.google" #list-trailing
        ><UButton
          icon="i-heroicons-command-line"
          :aria-pressed="dev"
          :variant="dev ? 'soft' : 'ghost'"
          color="neutral"
          @click="toggleDev"
          >Dev</UButton
        ></template
      >
      <template #list-leading>
        <UDropdownMenu
          :items="
            grouped.map((group) =>
              group.map((item) => {
                const { ui, ...rest } = item as typeof item & { ui?: unknown };
                return rest;
              }),
            )
          "
          :content="{ align: 'start' }"
          :external-icon="false"
        >
          <UButton
            color="neutral"
            variant="outline"
            :icon="currentNav?.icon"
            trailing-icon="i-heroicons-chevron-down"
            :aria-label="
              [currentNav?.label, 'Workspace navigation']
                .filter(Boolean)
                .join(' · ')
            "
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
          <template v-if="identity" #description>{{ identity }}</template>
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
          <BuildPipeline v-if="state.google && page === 'builds'" />
          <template v-else-if="page === 'overview'">
            <template v-if="state.google">
              <CloudRunInventory
                :key="state.expires"
                @inspect="play('inspect')"
              />
              <UButton
                to="#builds"
                external
                variant="outline"
                icon="i-heroicons-cube"
                class="mb-5"
                >View builds and triggers</UButton
              >
              <UCard v-if="dev" class="mb-5" :ui="{ body: 'space-y-5' }">
                <div class="flex flex-wrap items-center gap-4">
                  <div class="min-w-0 grow basis-72">
                    <h2 class="text-xl font-semibold text-highlighted">
                      Check your application
                    </h2>
                    <p class="mt-1.5 text-sm text-muted">
                      See what's running, check a deployment or open the logs.
                      The sandbox uses sample data.
                    </p>
                  </div>
                  <UButton
                    to="#sandbox"
                    external
                    size="lg"
                    variant="solid"
                    trailing-icon="i-heroicons-arrow-right"
                    >Open sandbox</UButton
                  >
                </div>
                <USeparator />
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <p class="text-sm text-muted">
                    Test the full console with a simulated admin account.
                  </p>
                  <UButton
                    variant="outline"
                    color="neutral"
                    :loading="busy"
                    @click="switchQa(enterQa)"
                    >Open QA as Admin</UButton
                  >
                </div>
              </UCard>
              <LiveJobs v-if="!qa" class="mb-5" />
            </template>
            <StackBoard
              v-else
              :state="state"
              :can-view-compute="can('compute.read')"
              @inspect="play('inspect')"
            />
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
          <LazySecretRequests
            v-else-if="page === 'requests'"
            :state="state"
            @refresh="refresh(state.actor)"
          />
          <LazyOperations
            v-else-if="
              page === 'services' ||
              page === 'jobs' ||
              page === 'logs' ||
              page === 'storage' ||
              page === 'admin' ||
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
          <NotificationChannels v-if="page === 'admin'" :state="state" />
          <template v-if="page === 'settings'">
            <UPageCard
              variant="subtle"
              description="Applies to this browser only."
              :as="{ title: 'h2' }"
              class="mt-4"
            >
              <template #title
                ><UIcon name="i-heroicons-adjustments-horizontal" class="size-4" />Interface
                feedback</template
              >
              <div class="max-w-2xl space-y-6">
                <UFormField
                  label="Motion"
                  :description="
                    (motion === 'reduce' ? 'Reduced motion' : 'Standard motion') +
                    ' · ' +
                    (preference === 'system' ? 'System' : 'Override')
                  "
                  orientation="horizontal"
                  class="max-sm:flex-col sm:items-center"
                >
                  <USelect
                    v-model="preference"
                    :items="motionOptions"
                    aria-label="Motion"
                    class="w-44"
                  />
                </UFormField>
                <div class="flex max-sm:flex-col max-sm:items-start sm:items-center justify-between gap-4">
                  <USwitch
                    :model-value="sounds"
                    label="Interface sounds"
                    description="Play a short cue when you open a resource or finish a change."
                    @update:model-value="setSounds"
                  />
                  <UButton
                    variant="ghost"
                    color="neutral"
                    icon="i-heroicons-speaker-wave"
                    :disabled="!sounds"
                    @click="play('success')"
                    >Play sample</UButton
                  >
                </div>
              </div>
              <p v-if="temporary" class="text-xs text-muted">
                Browser storage is unavailable. This preference lasts until
                reload.
              </p>
            </UPageCard>
            <LazyIamCheck v-if="!state.google" :state="state" />
            <UPageCard
              variant="subtle"
              description="Actions this session can take."
              :as="{ title: 'h2' }"
              class="mt-4"
            >
              <template #title
                ><UIcon name="i-heroicons-key" class="size-4" />Effective
                permissions</template
              >
              <div v-if="state.permissions.length" class="flex flex-wrap gap-2">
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
              </div>
              <p v-else class="text-sm text-muted">
                No effective permissions.
              </p>
            </UPageCard>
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
  <UModal
    v-if="state"
    :open="sandbox"
    :modal="false"
    :overlay="false"
    :dismissible="false"
    :transition="false"
    fullscreen
    title="Sandbox"
    description="Sample data"
    :content="{ onEscapeKeyDown: closeSandbox }"
    :ui="{
      content:
        'sandbox-window lg:inset-auto lg:w-[min(72rem,calc(100vw-4rem))] lg:h-[calc(100svh-8rem)] lg:min-w-[32rem] lg:min-h-[20rem] lg:rounded-xl lg:shadow-2xl lg:ring lg:ring-default lg:resize lg:overflow-hidden',
      header: 'min-h-0 py-2 sm:px-4 bg-elevated lg:cursor-move select-none',
      title: 'flex items-center gap-2 text-sm',
      description: 'mt-0 text-xs',
      close: 'top-1.5 end-2',
      body: 'p-0 sm:p-0 min-h-0',
    }"
    @update:open="(open) => open || closeSandbox()"
  >
    <template #title
      ><span ref="sandboxTitle" class="contents"
        ><UIcon name="i-heroicons-beaker" class="text-primary" />Sandbox</span
      ></template
    >
    <template #body>
      <SandboxWorkspace
        as="div"
        class="min-h-0"
        :initial-view="sandboxDestination"
        :actor="qa ? 'google' : state.actor"
      />
    </template>
  </UModal>
</template>
