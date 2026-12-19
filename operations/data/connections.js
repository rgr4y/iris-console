import {
  action,
  admin,
  ensure,
  go,
  inspect,
  number,
  readers,
  result,
  row,
  section,
  select,
  slug,
  text,
  toggle,
} from "../../server/lab/kit.js";
import { origins, permitted, selected } from "./model.js";
export function connections(ctx, d) {
  const { cache, sockets } = d;
  const scope = ctx.scope;
  const targets = permitted(ctx, cache);
  const inherited = (app) =>
    permitted(ctx, sockets)
      .filter((s) => sockets.clients[s.id].app === app.name)
      .map((s) => "https://" + s.id + ".example.test");
  const names = sockets.apps.map((a) => a.name);
  const allocation = () =>
    sockets.apps.map((a) => a.name + "=" + a.limit).join(", ");
  const cacheView = {
    id: "cache",
    group: "Data",
    title: "Key-value store",
    description: cache.name + " · " + cache.engine + " · " + cache.region,
    facts: {
      Usage: cache.used + " / " + cache.size + " GiB",
      Restarts: String(cache.restarts),
      State: cache.status,
    },
    sections: [
      section(
        "Cache clients",
        targets.map((t) =>
          row(
            t.id,
            {
              Application: t.app,
              Stage: t.environment,
              Identity: cache.clients[t.id].identity,
            },
            { status: cache.status === "Ready" ? "Connected" : "Offline" },
          ),
        ),
      ),
    ],
    actions: [
      action(
        "cache-scale",
        "Resize cache",
        "A resize restarts simulated clients. Lower capacity may evict existing keys.",
        [
          number("size", "Size in GiB", cache.size, 1, 64),
          toggle("eviction", "Approve eviction of excess keys"),
          select("probe", "Client probe", ["Healthy", "Failed"]),
        ],
        (v) => {
          ensure(Number.isInteger(v.size), "Choose whole GiB.");
          ensure(
            cache.status === "Ready",
            "Resume the cache before resizing.",
            409,
          );
          ensure(
            v.size >= cache.used || v.eviction,
            "Approve eviction or choose more space.",
            409,
          );
          if (v.probe === "Failed")
            return result(
              "Client check failed",
              "The previous capacity was retained.",
              { status: "failed" },
            );
          const evicted = Math.max(cache.used - v.size, 0);
          cache.used = Math.min(cache.used, v.size);
          cache.size = v.size;
          cache.restarts++;
          return result(
            "Cache size verified",
            "Simulated clients passed the reconnect check.",
            {
              facts: {
                Clients: "Reconnected",
                Evicted: evicted + " GiB",
                Capacity: cache.size + " GiB",
              },
            },
          );
        },
        {
          destructive: true,
          preview: (v) => ({
            target: cache.name,
            changes: {
              Consumers: targets.map((s) => s.environment).join(", ") || "None",
              Capacity: cache.size + " → " + v.size + " GiB",
            },
            warnings: ["Active connections will be interrupted."],
          }),
        },
      ),
      action(
        "cache-toggle",
        cache.status === "Ready" ? "Suspend cache" : "Resume cache",
        "Review impacted consumers before changing availability.",
        [],
        () => {
          cache.status = cache.status === "Ready" ? "Suspended" : "Ready";
          return result(
            "Cache state verified",
            cache.status === "Ready"
              ? "Client connections restored."
              : "Clients cannot reach the cache while suspended.",
            { facts: { State: cache.status } },
          );
        },
        {
          roles: admin,
          destructive: true,
          preview: () => ({
            target: cache.name,
            changes: { Consumers: String(targets.length) },
          }),
        },
      ),
    ],
    links: [go("Manage attachments", "resources")],
  };
  const socketView = {
    id: "realtime",
    group: "Data",
    title: "WebSockets",
    description: sockets.name + " · " + sockets.region + " · Realtime cluster",
    facts: {
      Capacity: String(sockets.capacity),
      Distribution: sockets.distribution,
      Connections: String(sockets.apps.reduce((n, a) => n + a.connections, 0)),
    },
    sections: [
      section(
        "Applications",
        sockets.apps.map((a) =>
          row(
            a.name,
            {
              Application: a.name,
              Connections: a.connections + " / " + a.limit,
              Messages: String(a.messages),
              Ping: a.ping + " s",
            },
            {
              details: {
                ...a,
                automaticOrigins: inherited(a),
                credential: "Managed per application",
              },
              status: a.connections >= a.limit ? "At capacity" : "Available",
            },
          ),
        ),
      ),
    ],
    actions: [
      action(
        "socket-new",
        "New application",
        "Review allowed origins and connection timing. Environment binding is a separate decision.",
        [
          text("name", "Application name", "signing"),
          text("origins", "Allowed HTTPS origins", "https://client.test"),
          number("ping", "Ping interval in seconds", 30, 5, 120),
          number("timeout", "Inactivity timeout in seconds", 75, 10, 600),
        ],
        (v) => {
          ensure(
            slug(v.name) && !names.includes(v.name),
            "Choose an unused application slug.",
          );
          ensure(
            v.timeout > v.ping,
            "Inactivity timeout must exceed the ping interval.",
          );
          const next = Math.floor(sockets.capacity / (names.length + 1));
          ensure(
            sockets.distribution === "Even" &&
              next >= 1 &&
              sockets.apps.every((a) => a.connections <= next),
            "Switch to even distribution and ensure enough headroom first.",
            409,
          );
          const app = {
            name: v.name,
            origins: origins(v.origins),
            ping: v.ping,
            timeout: v.timeout,
            connections: 0,
            messages: 0,
            limit: next,
          };
          sockets.apps.push(app);
          for (const a of sockets.apps) a.limit = next;
          return result(
            "WebSocket application created",
            "A distinct credential reference was reserved. No secrets are displayed.",
            {
              facts: {
                Application: app.name,
                "Inherited limit": String(next),
                Origins: app.origins.join(", "),
              },
            },
          );
        },
        {
          preview: () => ({
            target: sockets.name,
            changes: {
              "Even share": String(
                Math.floor(sockets.capacity / (names.length + 1)),
              ),
            },
          }),
        },
      ),
      action(
        "socket-quota",
        "Allocate connections",
        "Capacity is shared. Lowering a limit below current connections is blocked.",
        [
          number("capacity", "Total connections", sockets.capacity, 1, 50000),
          select(
            "distribution",
            "Distribution",
            ["Even", "Custom"],
            sockets.distribution,
          ),
          text("limits", "Application limits", allocation(), {
            when: { key: "distribution", value: "Custom" },
            description:
              "Enter every application as name=limit, separated by commas.",
          }),
        ],
        (v) => {
          ensure(
            Number.isInteger(v.capacity),
            "Set a whole number of connections.",
          );
          const map = new Map();
          if (v.distribution === "Custom") {
            for (const pair of v.limits.split(",")) {
              const [name, value, ...rest] = pair.trim().split("=");
              ensure(
                !rest.length &&
                  names.includes(name) &&
                  !map.has(name) &&
                  /^\d+$/.test(value),
                "Specify each application exactly once.",
              );
              map.set(name, Number(value));
            }
          } else
            for (const name of names)
              map.set(name, Math.floor(v.capacity / names.length));
          ensure(
            map.size === names.length &&
              Array.from(map.values()).reduce((sum, val) => sum + val, 0) <=
                v.capacity,
            "Allocations must cover every app and stay within total capacity.",
          );
          ensure(
            sockets.apps.every(
              (a) => map.get(a.name) >= Math.max(a.connections, 1),
            ),
            "An allocation would disconnect existing clients.",
            409,
          );
          sockets.distribution = v.distribution;
          sockets.capacity = v.capacity;
          for (const a of sockets.apps) a.limit = map.get(a.name);
          return result(
            "Limits read back",
            "Existing connections remain within capacity.",
            { facts: { Allocation: allocation() } },
          );
        },
        { roles: admin },
      ),
      action(
        "socket-check",
        "Test reconnect",
        "Evaluate origin, test identity and connection budget against one application.",
        [
          select("app", "Application", names),
          text(
            "origin",
            "Client origin",
            "https://" + scope.id + ".example.test",
          ),
          select("identity", "Credential", ["Valid", "Rejected"]),
          number("count", "Requested concurrent sessions", 1, 1, 50000),
        ],
        (v) => {
          const app = selected(sockets.apps, v.app);
          ensure(
            Number.isInteger(v.count),
            "Use a whole number of connections.",
          );
          const permitted =
            v.identity === "Valid" &&
            [...app.origins, ...inherited(app)].includes(v.origin);
          const status = !permitted
            ? "Denied"
            : v.count + app.connections > app.limit
              ? "Over quota"
              : "Reconnected";
          if (status === "Reconnected") app.messages += v.count;
          return result(
            "Handshake evaluated",
            "Synthetic clients disconnected after the test.",
            {
              facts: {
                Application: app.name,
                Connection: status,
                Inherited: inherited(app).join(", ") || "None",
              },
            },
          );
        },
      ),
      action(
        "socket-metrics",
        "Compare traffic",
        "Inspect current connection and message counts for one application or the entire cluster.",
        [select("app", "Metrics scope", ["All", ...names])],
        (v) => {
          const group = sockets.apps.filter(
            (a) => v.app === "All" || a.name === v.app,
          );
          return inspect("Realtime traffic", v.app, {
            facts: {
              Connections: String(group.reduce((n, a) => n + a.connections, 0)),
              Messages: String(group.reduce((n, a) => n + a.messages, 0)),
              Capacity: String(
                v.app === "All" ? sockets.capacity : group[0].limit,
              ),
            },
          });
        },
        { roles: readers, readOnly: true },
      ),
    ],
    links: [go("Environment binding", "resources")],
  };
  return [cacheView, socketView];
}
