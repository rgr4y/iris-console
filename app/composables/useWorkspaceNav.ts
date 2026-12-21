import { useEventListener } from "@vueuse/core";
import type { ConsoleState } from "~~/shared/console";
// Order follows the groups below: daily, infrastructure, observability, admin, you.
const pages = [
  ["overview", "Overview", "squares-2x2"],
  ["requests", "Requests", "inbox-arrow-down", "secrets.request"],
  ["builds", "Builds", "cube", "builds.read"],
  ["services", "Compute", "server", "compute.read"],
  ["jobs", "Jobs", "command-line", "inventory.read"],
  ["releases", "Releases", "square-3-stack-3d", "releases.read"],
  ["storage", "Inventory", "circle-stack", "inventory.read"],
  ["monitoring", "Monitoring", "chart-bar", "metrics.read"],
  ["logs", "Logs", "command-line", "logs.read"],
  ["admin", "Settings", "cog-6-tooth", "access.read"],
  ["access", "Access", "users", "access.read"],
  ["audit", "Audit", "clock", "audit.read"],
  ["settings", "Profile", "user-circle"],
] as const;
const groups: [string, string[]][] = [
  ["", ["overview", "requests"]],
  ["", ["builds", "services", "jobs", "releases", "storage"]],
  ["Observability", ["monitoring", "logs"]],
  ["Admin", ["admin", "access", "audit"]],
  ["", ["settings"]],
];
const current = () => location.hash.slice(1) || "overview";
const initial = () => (current().startsWith("sandbox") ? "overview" : current());
// With an account menu, Profile is reached from the name in it, not the sidebar.
export function useWorkspaceNav(
  state: Ref<ConsoleState | null>,
  accountMenu: Ref<boolean>,
) {
  const hash = ref(initial());
  const dev = ref(false);
  const entries = computed(() =>
    pages.filter(([name, , , permission]) =>
      state.value?.google && (name === "builds" || name === "admin")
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
    // The sandbox floats over whichever page was open.
    if (current().startsWith("sandbox")) return;
    hash.value = current();
    window.scrollTo(0, 0);
  });
  watch([state, hash], () => {
    if (state.value && page.value !== hash.value) location.hash = "overview";
  });
  useHead({ title: () => title.value + " · Iris" });
  // Sidebar and mobile menu: labelled groups, empty groups dropped.
  const grouped = computed(() =>
    groups
      .map(([label, names]) => {
        const members = items.value.filter(
          (item) =>
            names.includes(item.to.slice(1)) &&
            !(accountMenu.value && item.to === "#settings"),
        );
        return members.length && label
          ? [{ label, type: "label" as const }, ...members]
          : members;
      })
      .filter((group) => group.length),
  );
  return { page, title, items, grouped, dev };
}
