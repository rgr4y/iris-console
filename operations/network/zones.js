import { isIP } from "node:net";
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
  text,
  toggle,
} from "../../server/lab/kit.js";
export function hostname(value) {
  const host = value.toLowerCase();
  ensure(
    host.length <= 253 &&
      host.split(".").length >= 2 &&
      host
        .split(".")
        .every((p) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) &&
      /[a-z]/.test(host.split(".").at(-1)),
    "Enter a hostname without protocol, port or path.",
  );
  return host;
}

const rootName = (value) => {
  const host = hostname(value);
  ensure(
    host.split(".").length === 2 && host.endsWith(".test"),
    "Use a disposable root such as team.test. No live domains are modified.",
  );
  return host;
};
const seed = [
  ["app", 300, "CNAME", "service.example.test.", "Workload"],
  ["_acme-challenge", 300, "TXT", "managed-proof", "Certificate"],
  ["@", 3600, "MX", "10 mail.example.test.", "Operator"],
  ["@", 300, "TXT", '"verification=fixture"', "Operator"],
].map(([name, ttl, type, value, owner]) => ({ name, ttl, type, value, owner }));
const zoneFile = seed
  .slice(2)
  .map((r) => [r.name, r.ttl, r.type, r.value].join(" "))
  .join("\n");
function record(name, ttl, type, value) {
  ensure(
    name === "@" ||
      (/^[_a-zA-Z0-9-]{1,63}(\.[_a-zA-Z0-9-]{1,63})*$/.test(name) &&
        name.length < 190),
    "Use @ or a relative DNS label.",
  );
  ensure(
    Number.isInteger(ttl) && ttl >= 60 && ttl <= 86400,
    "Choose a TTL between 60 and 86400 seconds.",
  );
  ensure(
    ["TXT", "CNAME", "MX", "A", "AAAA"].includes(type),
    "Unsupported record type. Import A, AAAA, CNAME, TXT or MX records.",
  );
  ensure(
    value.trim() && value.length < 256 && !/[\r\n]/.test(value),
    "Enter one non-empty record value.",
  );
  if (type === "A" || type === "AAAA")
    ensure(isIP(value) === (type === "A" ? 4 : 6), "Invalid IP address.");
  if (type === "CNAME") {
    ensure(name !== "@", "The zone apex cannot contain a CNAME.");
    hostname(value.replace(/\.$/, ""));
  }
  if (type === "MX") {
    const parts = value.split(/\s+/);
    ensure(
      parts.length === 2 &&
        /^\d{1,5}$/.test(parts[0]) &&
        Number(parts[0]) <= 65535,
      "Include MX priority and a mail server.",
    );
    hostname(parts[1].replace(/\.$/, ""));
  }
  return { name: name.toLowerCase(), ttl, type, value, owner: "Operator" };
}
function edit(z, records, remove = false) {
  const next = structuredClone(z.records);
  ensure(!z.retired, "This cutover is archived.", 409);
  for (const entry of records) {
    const existing = next.filter((r) => r.name === entry.name);
    ensure(
      !existing.some((r) => r.owner !== "Operator"),
      "Change the environment attachment to modify this managed record.",
      409,
    );
    const old = existing.find((r) => r.type === entry.type);
    if (remove) {
      ensure(
        old?.value === entry.value,
        "Enter the current record value to confirm removal.",
        409,
      );
      next.splice(next.indexOf(old), 1);
    } else {
      ensure(
        !existing.some(
          (r) =>
            r.type !== entry.type &&
            (r.type === "CNAME" || entry.type === "CNAME"),
        ),
        "CNAME conflicts with another record.",
        409,
      );
      if (old) Object.assign(old, entry);
      else next.push(entry);
    }
  }
  z.records = next;
  z.checked = false;
  z.safe = false;
  z.observation = "Recheck destination";
  return result(
    "Destination updated",
    "Run preflight again before changing delegation.",
    {
      facts: {
        Records: String(next.length),
        "Changed rows": String(records.length),
      },
    },
  );
}
function zone(ctx, o) {
  const z = (o.zone ??= {
    records: structuredClone(seed.slice(0, 2)),
    checked: false,
    authority: "Original",
    observation: "Partial discovery",
    dnssec: "Unknown",
    safe: false,
  });
  const missing = seed.filter(
    (src) =>
      !z.records.some((r) =>
        ["name", "type", "value", "ttl"].every((k) => r[k] === src[k]),
      ),
  );
  const inventory = (rows) =>
    rows.map((r) =>
      row(
        r.name + "-" + r.type,
        { Name: r.name, Type: r.type, Value: r.value, TTL: String(r.ttl) },
        {
          status: r.owner,
          details: {
            zone: "example.test",
            owner: r.owner,
            attachment:
              r.owner === "Operator"
                ? "None"
                : "Application and certificate route",
            record: r,
          },
        },
      ),
    );
  const registrations = o.enrollments;
  const domain = select(
    "domain",
    "Domain",
    registrations.map((r) => r.domain),
  );
  const dns = {
    id: "dns",
    group: "Network",
    title: "DNS records",
    description:
      "Compare the full source zone with the records discovered at the new provider.",
    roles: admin,
    facts: {
      Zone: "example.test",
      Registrar: "External registrar",
      Authority: z.authority,
      Propagation: z.observation,
      DNSSEC: z.dnssec,
      "Missing or different": String(missing.length),
    },
    sections: [
      section("Destination records", inventory(z.records), {
        description:
          "New authority · ns1.destination.test and ns2.destination.test",
      }),
      section("Still needed", inventory(missing), {
        description:
          "Original authority · ns1.original.test and ns2.original.test",
        empty:
          "All required workload, certificate, mail and verification records match.",
      }),
      section(
        "Enrolled zones",
        registrations.map((r) =>
          row(
            r.domain,
            {
              Name: r.domain,
              Registrar: "External",
              Nameservers: r.ns,
              Expires: r.expires,
            },
            { status: r.status },
          ),
        ),
        { empty: "No additional hosted zones." },
      ),
    ],
    actions: [
      action(
        "zone-enroll",
        "Add existing domain",
        "Enroll DNS hosting only. Keep the current registrar and workload routes.",
        [text("domain", "Root domain", "partners.test")],
        (v) => {
          const name = rootName(v.domain);
          ensure(
            name !== "example.test" &&
              !registrations.some((r) => r.domain === name),
            "Zone already enrolled.",
            409,
          );
          const entry = {
            domain: name,
            status: "Pending",
            ns: "ns1.iris.test · ns2.iris.test",
            expires: new Date(Date.now() + 7 * 86400000).toISOString(),
          };
          registrations.push(entry);
          return result(
            "Delegation pending",
            "Check the full destination inventory before changing registrar nameservers.",
            {
              status: "pending",
              facts: {
                Domain: name,
                Nameservers: entry.ns,
                Expires: entry.expires,
              },
            },
          );
        },
        { roles: admin },
      ),
      action(
        "zone-enrollment",
        "Check nameservers",
        "Compare published delegation with assigned servers.",
        [
          domain,
          select("observation", "Observation", [
            "Pending",
            "Delegated",
            "Expired",
            "Restart",
          ]),
        ],
        (v) => {
          const entry = registrations.find((r) => r.domain === v.domain);
          ensure(entry, "Choose a pending enrollment.", 409);
          if (v.observation === "Restart") {
            entry.expires = new Date(Date.now() + 7 * 86400000).toISOString();
            entry.status = "Pending";
          } else {
            ensure(
              entry.status !== "Expired" &&
                Date.parse(entry.expires) > Date.now(),
              "Restart expired enrollment first.",
              409,
            );
            entry.status = v.observation;
          }
          return result(
            "Delegation checked",
            "No change to the registrar or attached environments.",
            {
              status: entry.status === "Delegated" ? "verified" : "pending",
              facts: { Domain: entry.domain, State: entry.status },
            },
          );
        },
        {
          roles: admin,
          disabled: registrations.length ? undefined : "Enroll a domain first.",
        },
      ),
      action(
        "zone-record",
        "Edit record",
        "Add, replace or remove one operator record in example.test. Managed records are locked.",
        [
          select("mode", "Action", ["Save", "Remove"]),
          text("name", "Relative name", "notes"),
          select("type", "Type", ["TXT", "MX", "A", "AAAA", "CNAME"]),
          text("value", "Value", "demo"),
          number("ttl", "TTL in seconds", 300, 60, 86400),
        ],
        (v) =>
          edit(
            z,
            [record(v.name, v.ttl, v.type, v.value)],
            v.mode === "Remove",
          ),
        {
          roles: admin,
          destructive: true,
          preview: (v) => ({
            target: v.name + ".example.test",
            changes: {
              Previous:
                z.records.find((r) => r.name === v.name && r.type === v.type)
                  ?.value || "None",
            },
          }),
        },
      ),
      action(
        "zone-import",
        "Import zone file",
        "Review the missing rows. One relative name, TTL, type and value per line. The whole import must validate.",
        [text("records", "Zone records", zoneFile, { kind: "textarea" })],
        (v) => {
          const entries = v.records.split(/\r?\n/).map((line) => {
            const match = line.trim().match(/^(\S+)\s+(\d+)\s+(\S+)\s+(.+)$/);
            ensure(match, "Expected name, TTL, type and value.");
            return record(match[1], Number(match[2]), match[3], match[4]);
          });
          ensure(
            new Set(entries.map((r) => r.name + " " + r.type)).size ===
              entries.length,
            "Split multiple records of one type into a reviewed record set.",
          );
          return edit(z, entries);
        },
        { roles: admin, destructive: true },
      ),
      action(
        "zone-preflight",
        "Verify destination",
        "Compare all records directly, verify signing compatibility and record the recovery owner.",
        [
          select("source", "Original zone", ["Signed", "Unsigned"]),
          select("signing", "Destination DNSSEC", [
            "Compatible",
            "Unknown",
            "Unsupported",
          ]),
          select("parent", "Registrar support", ["Coordinated", "Unconfirmed"]),
        ],
        (v) => {
          ensure(!z.retired, "Cutover already archived.", 409);
          ensure(
            !missing.length,
            "Missing or mismatched records block delegation.",
            409,
          );
          ensure(
            v.source === "Unsigned" ||
              (v.signing === "Compatible" && v.parent === "Coordinated"),
            "Verify registrar support and destination signing first.",
            409,
          );
          z.checked = true;
          z.dnssec = v.source === "Signed" ? "Coordinated" : "Unsigned";
          z.observation = "Destination verified";
          z.safe = false;
          return result(
            "Destination verified",
            "All source records match. Original authority is still available.",
            {
              facts: {
                DNSSEC: z.dnssec,
                Revert:
                  "Registrar owner · restore ns1.original.test and ns2.original.test",
                Checks: "Application, TLS, MX and ownership records",
              },
            },
          );
        },
        { roles: admin },
      ),
      action(
        "zone-observe",
        "Track cutover",
        "Observe the parent delegation, validating resolver and application checks separately.",
        [
          select("resolution", "Observed DNS", [
            "Original only",
            "Mixed",
            "Validation failure",
            "Missing record",
            "Destination only",
            "TTL elapsed",
          ]),
        ],
        (v) => {
          ensure(
            z.checked && !missing.length && !z.retired,
            "Pass preflight on the current records before cutover.",
            409,
          );
          if (v.resolution === "TTL elapsed")
            ensure(
              z.observation === "Destination only",
              "Verify destination-only resolver answers before waiting for TTL.",
              409,
            );
          z.observation = v.resolution;
          z.safe = v.resolution === "TTL elapsed";
          z.authority =
            v.resolution === "Original only" ? "Original" : "Destination";
          const good = z.safe || v.resolution === "Destination only";
          return result(
            good ? "New zone answers verified" : "Transition unresolved",
            "Keep the previous provider until the cache period and application checks pass.",
            {
              status: good ? "verified" : "pending",
              facts: {
                Parent: z.authority,
                Resolvers: z.observation,
                DNSSEC:
                  v.resolution === "Validation failure"
                    ? "Rejected signing chain"
                    : z.dnssec,
                "Web, TLS and mail": good
                  ? "Verified"
                  : v.resolution === "Missing record"
                    ? "Record missing"
                    : "Recheck required",
                Notification:
                  z.authority === "Destination"
                    ? "Nameserver change recorded"
                    : "None",
              },
            },
          );
        },
        { roles: admin },
      ),
      action(
        "zone-rollback",
        "Restore delegation",
        "Return the parent delegation to both original servers and validate the old route.",
        [],
        () => {
          ensure(!z.retired, "The original zone was already retired.", 409);
          Object.assign(z, {
            checked: false,
            authority: "Original",
            safe: false,
            observation: "Original only",
          });
          return result(
            "Original authority verified",
            "Baseline workload, DNSSEC and mail checks passed in the fixture.",
            { facts: { Authority: z.authority } },
          );
        },
        { roles: admin, destructive: true },
      ),
      action(
        "zone-retire",
        "Retire old zone",
        "Only remove the old hosting copy after propagation. Registration and workload bindings remain.",
        [text("confirm", "Type example.test")],
        (v) => {
          ensure(
            v.confirm === "example.test" &&
              z.safe &&
              !z.retired &&
              z.authority === "Destination",
            "Confirm the zone and verify TTL convergence first.",
            409,
          );
          z.retired = true;
          return result(
            "Old zone retired",
            "The destination still serves all verified records. Workload bindings were preserved.",
          );
        },
        { roles: admin, destructive: true },
      ),
    ],
    links: [
      go("Workload bindings", "domains"),
      go("Registrar", "registration"),
    ],
  };
  return dns;
}
function registration(o) {
  const list = o.registrations;
  function quote(v) {
    const domain = rootName(v.domain);
    ensure(
      !list.some((x) => x.domain === domain) &&
        !o.enrollments.some((x) => x.domain === domain) &&
        domain !== "example.test",
      "The domain is unavailable.",
      409,
    );
    return {
      Domain: domain,
      Term: v.term + " years",
      Registration: "$" + 12 * v.term,
      "Annual renewal": "$15",
      Contact: "Domain administrator",
      Payment: "Finance · sandbox invoice",
      Registrar: "Fixture registrar",
    };
  }
  const fields = [
    text("domain", "Proposed name", "paperwork.test"),
    number("term", "Years", 1, 1, 5),
    toggle("auto", "Auto-renew", true),
  ];
  return {
    id: "registration",
    group: "Network",
    title: "Registration",
    roles: ["finance", "admin"],
    description:
      "Review synthetic pricing and renewal ownership. No registrar, payment or transfer requests are sent.",
    sections: [
      section(
        "Registrations",
        list.map((r) =>
          row(
            r.domain,
            {
              Domain: r.domain,
              Expires: r.expires,
              Renewal: r.auto ? "Automatic · $15" : "Manual · $15",
            },
            {
              status: r.status,
              details: {
                ...r,
                transfer: "Not requested",
                dns: "Managed separately",
              },
            },
          ),
        ),
        { empty: "No registrations in this project." },
      ),
    ],
    actions: [
      action(
        "registration-quote",
        "Check availability",
        "Compare sample term, eligibility, price and renewal details.",
        fields,
        (v) =>
          inspect(
            "Available in sandbox",
            "Reserved .test names are for this simulation only.",
            { facts: quote(v) },
          ),
        { roles: ["finance", "admin"], readOnly: true },
      ),
      action(
        "register-domain",
        "Simulate registration",
        "Confirm owner and invoice before recording a simulated registration.",
        [
          ...fields,
          toggle("confirm", "I reviewed the sandbox invoice and contact"),
        ],
        (v) => {
          const facts = quote(v);
          ensure(
            Number.isInteger(v.term) && v.confirm,
            "Review the term and confirm contact details.",
          );
          const expires = new Date();
          expires.setUTCFullYear(expires.getUTCFullYear() + v.term);
          list.push({
            domain: facts.Domain,
            auto: v.auto,
            expires: expires.toISOString().slice(0, 10),
            contact: facts.Contact,
            payment: facts.Payment,
            status: "Registered",
          });
          return result(
            "Registration recorded",
            "Simulated invoice recorded. No hosted zone or environment attachment was created.",
            { facts },
          );
        },
        {
          roles: admin,
          destructive: true,
          preview: (v) => ({ target: v.domain, changes: quote(v) }),
        },
      ),
      action(
        "domain-renew",
        "Manage renewal",
        "Verify renewal or update expiry and contact status. Nameservers stay unchanged.",
        [
          select(
            "domain",
            "Domain",
            list.map((x) => x.domain),
          ),
          toggle("auto", "Auto-renew", true),
          select("billing", "Registrar response", [
            "Approved",
            "Declined",
            "Contact unverified",
            "Expired",
            "Settings only",
          ]),
        ],
        (v) => {
          const entry = list.find((r) => r.domain === v.domain);
          ensure(entry, "No matching registration.", 409);
          entry.auto = v.auto;
          entry.status =
            {
              Declined: "Payment failed",
              "Contact unverified": "Contact verification needed",
              Expired: "Expired",
            }[v.billing] || "Registered";
          if (v.billing === "Approved") {
            const d = new Date(entry.expires);
            d.setUTCFullYear(d.getUTCFullYear() + 1);
            entry.expires = d.toISOString().slice(0, 10);
          }
          return result(
            "Renewal status checked",
            "Transfer and DNS ownership are unchanged.",
            {
              status: entry.status === "Registered" ? "verified" : "pending",
              facts: {
                State: entry.status,
                Expires: entry.expires,
                Contact: entry.contact,
                Billing: entry.payment,
              },
            },
          );
        },
        {
          roles: admin,
          disabled: list.length ? undefined : "No registered domain.",
        },
      ),
    ],
  };
}
export const dnsViews = (ctx, o) => [zone(ctx, o), registration(o)];
