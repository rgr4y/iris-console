import { isIPv4 } from "node:net";
import {
  action,
  admin,
  ensure,
  inspect,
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
export function connectivityView(ctx, n) {
  const s = ctx.scope,
    peers = ctx.scopes.filter((x) => x.region === s.region);
  const hostname = s.id + ".internal.example.test";
  const sources = peers.map((x) => option(x.id, x.app + " · " + x.environment));
  const external = n.external;
  const methods = ["VPC peering", "Service attachment", "Published resource"];
  const addressSet = ["192.0.2.30", "192.0.2.31"];
  n.published ??= now();
  return {
    id: "private-network",
    group: "Network",
    title: "Private access",
    description:
      "Model internal routes and partner access. No network traffic leaves the sandbox.",
    facts: {
      Destination: hostname,
      Region: s.region,
      Transport: "HTTPS · 443",
      Network: "workload-vpc",
    },
    sections: [
      section(
        "Inbound access",
        peers.map((p) =>
          row(
            p.id,
            {
              Source: p.environment,
              Identity: "runtime-" + p.id,
              Destination: s.environment,
            },
            {
              status: n.ingress?.allowed.includes(p.id) ? "Allowed" : "Denied",
              details: {
                staged: n.plan?.allowed.includes(p.id) ?? false,
                source: p.resource,
                destination: s.resource,
                protocol: "HTTPS",
                egress: "Direct VPC",
              },
            },
          ),
        ),
      ),
      section(
        "Partner connectivity",
        external
          ? [
              row(
                external.id,
                {
                  Method: external.method,
                  Target: external.target,
                  Expires: external.expires,
                },
                { status: external.status, details: external },
              ),
            ]
          : [],
        { empty: "No pending or active partner connection." },
      ),
      section("Egress inventory", [
        row(
          "egress",
          {
            Region: s.region,
            Addresses: addressSet.join(", "),
            Published: n.published,
          },
          {
            details: {
              source: "Simulated shared regional inventory",
              added: addressSet[1],
              owner: "Platform operator",
              alternative: "Reserved Cloud NAT address",
            },
          },
        ),
      ]),
    ],
    actions: [
      action(
        "private-plan",
        "Stage ingress",
        "Authorize the named source identities for a receiver on this private network. Activation requires deployment.",
        [
          toggle("entitled", "Eligible private cluster", true),
          select("region", "Network region", [
            s.region,
            s.region === "us-east1" ? "us-west1" : "us-east1",
          ]),
          select(
            "source",
            "Permitted source",
            [
              ...sources,
              option("all", "All eligible environments"),
              option("none", "Deny all"),
            ],
            s.id,
          ),
        ],
        (v) => {
          ensure(v.entitled, "Private cluster access is unavailable.", 403);
          ensure(
            v.region === s.region,
            "Source and destination must share this regional network.",
            409,
          );
          n.plan = {
            allowed:
              v.source === "all"
                ? peers.map((x) => x.id)
                : v.source === "none"
                  ? []
                  : [v.source],
            receiver: s.resource,
          };
          return result(
            "Ingress staged",
            "Deploy before testing reachability.",
            {
              status: "pending",
              facts: {
                Receiver: hostname,
                Sources: n.plan.allowed.join(", ") || "None",
              },
            },
          );
        },
      ),
      action(
        "private-deploy",
        "Deploy ingress",
        "Activate the reviewed internal routing plan for this receiver only.",
        [],
        () => {
          ensure(
            n.plan && n.plan.receiver === s.resource,
            "No matching plan.",
            409,
          );
          ensure(s.status !== "Stopped", "Resume the receiver first.", 409);
          n.ingress = n.plan;
          delete n.plan;
          return result(
            "Ingress deployed",
            "Use the probe to compare an allowed and a denied source.",
            {
              facts: {
                Host: hostname,
                Allowed: n.ingress.allowed.join(", ") || "None",
              },
            },
          );
        },
        {
          disabled: n.plan ? undefined : "No staged route.",
          preview: () => ({
            target: hostname,
            changes: {
              Sources: n.plan?.allowed.join(", ") || "None",
              Transport: "HTTPS only",
            },
          }),
        },
      ),
      action(
        "private-probe",
        "Test internal path",
        "Simulate a call from a workload identity, including transport enforcement.",
        [
          select(
            "source",
            "Source",
            [...sources, option("outside", "Untrusted network")],
            s.id,
          ),
          select("protocol", "Protocol", ["HTTPS", "HTTP"]),
        ],
        (v) => {
          ensure(n.ingress, "No ingress has been deployed.", 409);
          const reachable =
            n.ingress.allowed.includes(v.source) &&
            v.protocol === "HTTPS" &&
            s.status !== "Stopped";
          return inspect(
            "Reachability checked",
            "Only the selected destination was evaluated.",
            {
              facts: {
                Result: reachable ? "Reachable" : "Denied",
                Host: hostname,
                Source: v.source,
                Protocol: v.protocol,
              },
            },
          );
        },
        { readOnly: true, roles: readers },
      ),
      action(
        "external-request",
        "Request connection",
        "Prepare an isolated partner link. The other network owner must accept before verification.",
        [
          select("method", "Connection type", methods),
          select("network", "Peer network", ["partner-test-vpc"], undefined, {
            when: { key: "method", value: methods[0] },
          }),
          select(
            "attachment",
            "Producer service",
            ["signing-test-attachment"],
            undefined,
            { when: { key: "method", value: methods[1] } },
          ),
          select(
            "resource",
            "Published resource",
            ["paperwork-test-db"],
            undefined,
            { when: { key: "method", value: methods[2] } },
          ),
        ],
        (v) => {
          ensure(
            !external || external.status === "Expired",
            "Finish or expire the current request before replacing it.",
            409,
          );
          n.external = {
            id: "peer-" + s.id,
            method: v.method,
            target: v.network || v.attachment || v.resource,
            region: s.region,
            source: s.resource,
            status: "Awaiting partner",
            expires: new Date(Date.now() + 86400000).toISOString(),
            transport: "TLS",
          };
          return result(
            "Connection requested",
            "External acceptance is pending. The network is not yet active.",
            {
              status: "pending",
              facts: {
                Method: v.method,
                Target: n.external.target,
                Expires: n.external.expires,
              },
            },
          );
        },
        { roles: admin },
      ),
      action(
        "external-progress",
        "Check connection",
        "Record partner acceptance, verify routing and DNS, then test the exact source workload.",
        [
          select("stage", "Observation", [
            "Accept",
            "Verify route",
            "DNS mismatch",
            "Probe workload",
            "Expire",
          ]),
        ],
        (v) => {
          ensure(external, "No connection request.", 409);
          if (
            v.stage === "Expire" ||
            Date.parse(external.expires) <= Date.now()
          )
            external.status = "Expired";
          else {
            const required = {
              Accept: "Awaiting partner",
              "Verify route": "Accepted",
              "DNS mismatch": "Accepted",
              "Probe workload": "Route verified",
            };
            ensure(
              required[v.stage] === external.status,
              "Check the current request and complete each stage in order.",
              409,
            );
            if (v.stage === "DNS mismatch")
              return result(
                "Private DNS unresolved",
                "Check the partner record and route table before probing.",
                { status: "pending" },
              );
            if (v.stage === "Probe workload")
              ensure(
                s.status !== "Stopped",
                "Source workload is stopped.",
                409,
              );
            external.status = {
              Accept: "Accepted",
              "Verify route": "Route verified",
              "Probe workload": "Active",
            }[v.stage];
          }
          return result(
            "Partner link checked",
            "Only a successful workload probe establishes active status.",
            {
              status: external.status === "Active" ? "verified" : "pending",
              facts: {
                State: external.status,
                Target: external.target,
                Source: s.resource,
              },
            },
          );
        },
        {
          roles: admin,
          disabled: external
            ? undefined
            : "Request a partner connection first.",
        },
      ),
      action(
        "egress-compare",
        "Compare egress",
        "Check the partner allowlist against a timestamped address set. No partner rules will be changed.",
        [
          select("model", "Egress ownership", [
            "Shared regional",
            "Reserved Cloud NAT",
            "Unknown",
          ]),
          text("allowlist", "Partner IPv4 addresses", "192.0.2.30", {
            description:
              "Comma-separated addresses from the sandbox destination.",
          }),
          select("endpoint", "Approved fixture", ["partner.example.test"]),
        ],
        (v) => {
          if (v.model === "Unknown")
            return result(
              "Egress unverified",
              "Verify the egress model and region before requesting an allowlist change.",
              { status: "unknown" },
            );
          const allowed = v.allowlist.split(",").map((x) => x.trim());
          ensure(
            allowed.every(isIPv4),
            "Enter IPv4 addresses separated by commas.",
          );
          const expected =
            v.model === "Shared regional" ? addressSet : ["198.51.100.22"];
          const missing = expected.filter((ip) => !allowed.includes(ip));
          return inspect(
            "Allowlist compared",
            missing.length
              ? "Request the missing addresses from the destination owner. Keep old entries until a successful probe."
              : "Fixture accepts traffic from the modeled address set.",
            {
              facts: {
                Region: s.region,
                Published: n.published,
                Owner: v.model,
                New: expected.at(-1),
                Missing: missing.join(", ") || "None",
                Probe: missing.length ? "Blocked" : "Reachable",
                Destination: v.endpoint,
              },
            },
          );
        },
        { roles: readers, readOnly: true },
      ),
    ],
  };
}
