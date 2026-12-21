import { useEventListener } from "@vueuse/core";
import type { ConsoleState } from "~~/shared/console";
const pages = [
  ["overview", "Overview", "squares-2x2"],
  ["builds", "Builds", "cube", "builds.read"],
  ["services", "Compute", "server", "compute.read"],
  ["jobs", "Jobs", "command-line", "inventory.read"],
  ["monitoring", "Monitoring", "chart-bar", "metrics.read"],
  ["releases", "Releases", "square-3-stack-3d", "releases.read"],
  ["logs", "Logs", "command-line", "logs.read"],
  ["storage", "Inventory", "circle-stack", "inventory.read"],
  ["access", "Access", "users", "access.read"],
  ["requests", "Requests", "inbox-arrow-down", "secrets.request"],
  ["audit", "Audit", "clock", "audit.read"],
  ["settings", "Settings", "cog-6-tooth"],
] as const;
const current = () => location.hash.slice(1) || "overview";
export function useWorkspaceNav(state: Ref<ConsoleState | null>) {
  const hash = ref(current());
  const dev = ref(false);
  const entries = computed(() =>
    pages.filter(([name, , , permission]) =>
      state.value?.google && name === "builds"
        ? true
        : state.value?.google && name === "access" && !dev.value
          ? false
          : !permission ||
            state.value?.permissions.includes(permission) ||
            (name === "access" && state.value?.google) ||
            (name === "storage" &&
              state.value?.permissions.includes("secrets.list")) ||
            (name === "requests" &&
              state.value?.permissions.includes("secrets.approve")),
    ),
  );
  const active = computed(
    () => entries.value.find(([name]) => name === hash.value) ?? pages[0],
  );
  const page = computed(() => active.value[0]);
  const title = computed(() =>
    page.value === "overview" ? "NotaryDash" : active.value[1],
  );
  const items = computed(() =>
    entries.value.map(([name, label, icon]) => ({
      label,
      to: "#" + name,
      external: true,
      active: page.value === name,
      icon: "i-heroicons-" + icon,
      ui:
        page.value === name
          ? {
              link: "before:bg-primary text-inverted hover:text-inverted",
              linkLeadingIcon: "text-inverted",
            }
          : {},
    })),
  );
  useEventListener(window, "hashchange", () => {
    hash.value = current();
    window.scrollTo(0, 0);
  });
  watch([state, hash], () => {
    if (
      state.value &&
      ![
        "sandbox",
        "sandbox/compute",
        "sandbox/compute-settings",
        "sandbox/jobs",
      ].includes(hash.value) &&
      page.value !== hash.value
    )
      location.hash = "overview";
  });
  useHead({ title: () => title.value + " · Iris" });
  return { page, title, items, dev };
}
