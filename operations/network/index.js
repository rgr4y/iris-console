import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  now,
  option,
  readers,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";
import { dnsViews, hostname } from "./zones.js";
import { edgeView } from "./edge.js";
import { connectivityView } from "./private.js";

function routeViews(ctx, o, n) {
  const { scope, scopes } = ctx;
  const native =
    scope.resource.split("/").at(-1) + "." + scope.region + ".run.example.test";
  const domains = o.routes.filter((r) => r.scope === scope.id);
  const selected = (host) => {
    const r = domains.find((d) => d.host === host);
    ensure(r, "Route is no longer attached.", 409);
    return r;
  };
  const choices = select(
    "host",
    "Custom hostname",
    domains.map((r) => r.host),
  );
  const stages = [
    "Proof matched",
    "DNS propagated",
    "Certificate ready",
    "DNS mismatch",
    "Certificate failed",
  ];
  const asRow = (r) =>
    row(
      r.host,
      { Hostname: r.host, Ownership: r.owner, DNS: r.dns, TLS: r.tls },
      {
        status: r.primary
          ? "Primary"
          : r.tls === "Ready"
            ? "Connected"
            : "Pending",
        tone: r.tls === "Ready" ? "success" : "warning",
        details: {
          target: scope.resource,
          verification: "TXT _iris." + r.host + " = " + r.proof,
          route: "CNAME " + r.host + " → " + native,
          certificate: r.tls,
          redirect: r.primary
            ? "None"
            : (domains.find((x) => x.primary)?.host ?? "None"),
          owner: "Environment route",
          lastCheck: r.checked ?? "Not checked",
        },
        links: [
          launch("Verify", "verify-host", { host: r.host }),
          launch("Make primary", "primary-host", { host: r.host }),
          launch("Move", "move-host", { host: r.host }),
          launch("Remove", "detach-host", { host: r.host }),
        ],
      },
    );
  function attach(v) {
    const host = hostname(v.host);
    ensure(
      host !== native && !o.routes.some((r) => r.host === host),
      "That hostname already has an owner in this project.",
      409,
    );
    ensure(
      !host.endsWith(".run.example.test"),
      "Provider endpoints cannot be attached as custom names.",
    );
    const r = {
      host,
      scope: scope.id,
      owner: "Pending",
      dns: "Pending",
      tls: "Not issued",
      proof: "proof-" + scope.id + "-" + (o.routes.length + 1),
      primary: false,
    };
    o.routes.push(r);
    return result(
      "Waiting for ownership",
      "Create verification records in the authoritative zone, then check each stage separately.",
      {
        status: "pending",
        facts: {
          Hostname: host,
          TXT: "_iris." + host + " = " + r.proof,
          CNAME: native,
        },
        links: [launch("Check ownership", "verify-host", { host })],
      },
    );
  }
  const eligible = scopes.filter((x) => x.id !== scope.id);
  return {
    id: "domains",
    group: "Network",
    title: "Domains",
    description:
      "Check ownership, DNS propagation and TLS before changing the canonical route.",
    facts: {
      Primary: domains.find((r) => r.primary)?.host ?? "Unset",
      "Provider endpoint": n.native ? "Enabled" : "Disabled",
    },
    sections: [
      section("Custom routes", domains.map(asRow), {
        empty: "No custom routes attached.",
      }),
      section("Provider endpoint", [
        row(
          "endpoint",
          {
            Hostname: native,
            Owner: "Cloud Run fixture",
            Exposure: n.native ? "Enabled" : "Disabled",
          },
          {
            details: {
              service: scope.resource,
              rename:
                "Provider-owned. Attach a custom name to change the public hostname.",
            },
          },
        ),
      ]),
    ],
    actions: [
      action(
        "attach-host",
        "Connect domain",
        "Add a custom hostname to this environment. DNS hosting and registration stay separate.",
        [text("host", "Hostname", "sign.example.test")],
        attach,
      ),
      action(
        "verify-host",
        "Verify route",
        "Check each verification signal separately. A DNS change invalidates certificate readiness.",
        [choices, select("stage", "Observation", stages)],
        (v) => {
          const r = selected(v.host);
          if (v.stage === "Proof matched") r.owner = "Verified";
          else if (v.stage === "DNS mismatch") {
            r.dns = "Mismatch";
            r.tls = "Not issued";
          } else if (v.stage === "DNS propagated") {
            ensure(
              r.owner === "Verified",
              "Verify domain ownership first.",
              409,
            );
            r.dns = "Ready";
          } else {
            ensure(
              r.owner === "Verified" && r.dns === "Ready",
              "Verify ownership and DNS first.",
              409,
            );
            r.tls = v.stage === "Certificate ready" ? "Ready" : "Failed";
          }
          r.checked = now();
          return result(
            "Route checked",
            r.tls === "Ready"
              ? "HTTPS responds at the intended environment."
              : "Traffic readiness has not been confirmed.",
            {
              status: r.tls === "Ready" ? "verified" : "pending",
              facts: {
                Hostname: r.host,
                Ownership: r.owner,
                DNS: r.dns,
                TLS: r.tls,
                Target: scope.resource,
              },
            },
          );
        },
        { rowOnly: true },
      ),
      action(
        "primary-host",
        "Make primary",
        "Check both routes before redirecting the old hostname to the new one.",
        [choices],
        (v) => {
          const next = selected(v.host),
            old = domains.find((x) => x.primary);
          ensure(
            next.tls === "Ready" &&
              next.dns === "Ready" &&
              (!old || old.tls === "Ready"),
            "Both routes need a working certificate and DNS.",
            409,
          );
          for (const d of domains) d.primary = d === next;
          return result(
            "Canonical hostname verified",
            "The previous hostname stays attached.",
            {
              facts: {
                Primary: next.host,
                Redirect:
                  old && old !== next
                    ? old.host + " → " + next.host
                    : "No redirect needed",
                HTTPS: "200",
              },
            },
          );
        },
        { rowOnly: true, destructive: true },
      ),
      action(
        "native-host",
        "Provider access",
        "Disabling a public URL does not delete its service or DNS zone.",
        [toggle("enabled", "Enable provider endpoint", n.native)],
        (v) => {
          ensure(
            v.enabled || domains.some((r) => r.primary && r.tls === "Ready"),
            "Keep a working entry point.",
            409,
          );
          n.native = v.enabled;
          return result(
            "Endpoint policy verified",
            native + " · " + (n.native ? "Enabled" : "Disabled"),
          );
        },
        { roles: admin, destructive: true },
      ),
      action(
        "move-host",
        "Move hostname",
        "An environment change clears TLS and DNS readiness. Provider-managed records must be rechecked.",
        [
          choices,
          select(
            "destination",
            "Environment",
            eligible.map((d) => option(d.id, d.app + " · " + d.environment)),
          ),
        ],
        (v) => {
          const r = selected(v.host);
          ensure(!r.primary, "Switch the primary hostname first.", 409);
          ensure(
            eligible.some((x) => x.id === v.destination),
            "Target is not eligible.",
            403,
          );
          Object.assign(r, {
            scope: v.destination,
            dns: "Pending",
            tls: "Not issued",
          });
          return result(
            "Hostname moved",
            "Verify DNS and issue the new certificate in the destination.",
            {
              status: "pending",
              links: [go("Review destination", "domains", v.destination)],
            },
          );
        },
        {
          roles: admin,
          rowOnly: true,
          destructive: true,
          disabled: eligible.length
            ? undefined
            : "No other environment available.",
        },
      ),
      action(
        "detach-host",
        "Remove hostname",
        "Remove this custom route and its managed records. Registration is unchanged.",
        [choices, text("confirm", "Type the hostname")],
        (v) => {
          const r = selected(v.host);
          ensure(!r.primary, "Switch the primary hostname first.", 409);
          ensure(r.host === v.confirm, "Confirm the exact hostname.");
          o.routes.splice(o.routes.indexOf(r), 1);
          return result(
            "Route detached",
            "The host is absent from this environment. Check any external DNS aliases.",
          );
        },
        { roles: admin, rowOnly: true, destructive: true },
      ),
    ],
    links: [
      go("DNS records", "dns"),
      go("Registration", "registration"),
      go("Edge policy", "edge"),
    ],
  };
}
export function views(ctx) {
  const o = (ctx.org.network ??= {
    routes: [],
    registrations: [],
    enrollments: [],
  });
  const n = (ctx.state.network ??= { native: true });
  if (!n.seeded) {
    n.seeded = true;
    if (!ctx.state.workspace?.disposable)
      o.routes.push({
        host: ctx.scope.id + ".example.test",
        owner: "Verified",
        dns: "Ready",
        tls: "Ready",
        scope: ctx.scope.id,
        primary: true,
        proof: "verified-" + ctx.scope.id,
      });
  }
  return [
    routeViews(ctx, o, n),
    ...dnsViews(ctx, o),
    edgeView(ctx, n, o),
    connectivityView(ctx, n),
  ];
}
