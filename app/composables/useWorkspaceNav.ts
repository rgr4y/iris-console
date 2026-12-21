import { useEventListener } from "@vueuse/core";
import type { ConsoleState } from "~~/shared/console";
// Order follows the groups below: daily, infrastructure, observability, admin, you.
const pages = [
  ["overview", "Overview", "squares-2x2"],
  ["requests", "Requests", "inbox-arrow-down", "secrets.request"],
  ["jobs", "Jobs", "command-line", "inventory.read"],
  ["builds", "Builds", "cube", "builds.read"],
  ["services", "Compute", "server", "compute.read"],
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
  ["", ["jobs", "builds", "services", "releases", "storage"]],
  ["Observability", ["monitoring", "logs"]],
  ["Admin", ["admin", "access", "audit"]],
  ["", ["settings"]],
];
// A live Google session sees only real resources. Everything simulated lives
// behind the Dev menu (sandbox, QA). Audit stays out until it holds real records.
const live = ["overview", "requests", "jobs", "builds", "admin", "settings"];

// Routes are hashes, `#page/item/...`: the server never sees them, so a hard
// refresh, back/forward and the OAuth round trip need no server fallback.
// The sandbox floats over whichever page was open and is not a route here.
const sandboxed = () => location.hash.slice(1).startsWith("sandbox");
function parse() {
  const [page, ...item] = sandboxed() ? [] : location.hash.slice(1).split("/");
  return {
    page: page || "overview",
    item: item.map((part) => decodeURIComponent(part)).join("/"),
  };
}
const route = ref(parse());
const hrefOf = (page: string, item = "") =>
  "#" +
  [page, ...(item ? item.split("/") : [])].map(encodeURIComponent).join("/");

// The drilled-in item of the page that called this (a drawer, a build, a
// request), as a two-way binding to the URL. Setting it pushes history.
export function useRouteItem() {
  const page = route.value.page;
  return computed({
    get: () => (route.value.page === page ? route.value.item : ""),
    set: (item: string) => {
      if (route.value.page !== page || route.value.item === item) return;
      // Update now so watchers never see the old item before hashchange.
      route.value = { page, item };
      location.hash = hrefOf(page, item);
    },
  });
}

// With an account menu, Profile is reached from the name in it, not the sidebar.
export function useWorkspaceNav(
  state: Ref<ConsoleState | null>,
  accountMenu: Ref<boolean>,
) {
  const entries = computed(() => {
    const current = state.value;
    if (current?.google) return pages.filter(([name]) => live.includes(name));
    return pages.filter(
      ([name, , , permission]) =>
        !permission ||
        current?.permissions.includes(permission) ||
        (name === "storage" && current?.permissions.includes("secrets.list")) ||
        (name === "requests" &&
          current?.permissions.includes("secrets.approve")),
    );
  });
  const active = computed(() =>
    entries.value.find(([name]) => name === route.value.page),
  );
  const page = computed(() => active.value?.[0] ?? "unavailable");
  const title = computed(() =>
    page.value === "overview" ? "NotaryDash" : (active.value?.[1] ?? "Unavailable"),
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
  const crumbs = computed(() => [
    { label: "Workspace", to: "#overview", external: true },
    {
      label: active.value?.[1] ?? "Unavailable",
      to: hrefOf(route.value.page),
      external: true,
    },
    ...(route.value.item
      ? [
          {
            label: route.value.item,
            to: hrefOf(route.value.page, route.value.item),
            external: true,
          },
        ]
      : []),
  ]);
  useEventListener(window, "hashchange", () => {
    if (sandboxed()) return;
    const previous = route.value.page;
    route.value = parse();
    if (route.value.page !== previous) window.scrollTo(0, 0);
  });
  // A route this session may not see (another role, a dropped permission)
  // goes to Overview without a history entry. Live and QA routes are in the
  // allowlist above, so a refresh lands where it was.
  watch([state, active], () => {
    if (state.value && !active.value) location.replace("#overview");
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
  return { page, title, items, grouped, crumbs };
}
