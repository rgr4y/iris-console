import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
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
import {
  bucket,
  generated,
  options,
  origins,
  permitted,
  selected,
  unique,
} from "./model.js";
const pieces = (value) =>
  value
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const headers = (value) => {
  const keys = pieces(value).map((s) => s.toLowerCase());
  ensure(
    keys.every((k) => /^[a-z0-9-]+$/.test(k)),
    "Enter comma-separated header names.",
  );
  return [...new Set(keys)];
};
const verbs = ["GET", "HEAD", "PUT", "POST", "DELETE"];
export function buckets(ctx, d, local) {
  const current = selected(d.buckets, local.bucket);
  const { cors } = current;
  const automatic = generated(ctx, current);
  const workload = current.clients[ctx.scope.id];
  const originsList = [...new Set([...automatic, ...cors.origins])];
  const actions = [
    action(
      "bucket-open",
      "Select bucket",
      "Open a specific bucket in this project.",
      [select("name", "Bucket", options(d.buckets), current.name)],
      (v) => {
        local.bucket = selected(d.buckets, v.name).name;
        return result("Bucket selected", local.bucket, {
          links: [go("Review bucket", "buckets")],
        });
      },
      { roles: readers },
    ),
    action(
      "bucket-new",
      "Create bucket",
      "Placement is fixed at creation. Start private with no keys or environment bindings.",
      [
        text("name", "Bucket name", "signed-documents"),
        select("jurisdiction", "Jurisdiction", ["US", "EU"]),
        select("region", "Location hint", [
          "us-west1",
          "us-east1",
          "europe-west1",
        ]),
        number("retention", "Retention in days", 7, 0, 365),
        number("expiry", "Delete after days", 90, 1, 3650),
      ],
      (v) => {
        unique(d, v.name);
        ensure(
          (v.region.startsWith("us-") ? "US" : "EU") === v.jurisdiction,
          "Place the bucket within the selected jurisdiction.",
        );
        ensure(
          v.retention <= v.expiry &&
            Number.isInteger(v.expiry) &&
            Number.isInteger(v.retention),
          "Expiry cannot precede retention. Use whole days.",
        );
        const created = bucket(v.name, v.region, v.jurisdiction);
        Object.assign(created, { retention: v.retention, expiry: v.expiry });
        d.buckets.push(created);
        local.bucket = v.name;
        return result(
          "Private bucket provisioned",
          "Check visibility separately before attaching a workload.",
          {
            facts: {
              Name: created.name,
              Location: created.region,
              Jurisdiction: created.location,
            },
          },
        );
      },
      {
        preview: (v) => ({
          target: v.name,
          warnings: [
            "Location and jurisdiction cannot be edited after creation.",
          ],
        }),
      },
    ),
    action(
      "bucket-visibility",
      "Change visibility",
      "Bucket-wide access is separate from CORS and workload permissions.",
      [
        select("access", "Visibility", ["Private", "Public"], current.access),
        toggle("confirm", "Approve public read access"),
      ],
      (v) => {
        ensure(
          v.access !== "Public" || v.confirm,
          "Explicitly confirm public read access.",
        );
        current.access = v.access;
        return result(
          "Visibility verified",
          "Anonymous access to a disposable object was evaluated.",
          {
            facts: {
              Visibility: current.access,
              "Anonymous read":
                current.access === "Public" ? "Allowed" : "Denied",
            },
          },
        );
      },
      {
        roles: admin,
        destructive: true,
        preview: () => ({
          target: current.name,
          changes: { Current: current.access },
        }),
      },
    ),
    action(
      "bucket-check",
      "Test object access",
      "Check a disposable object against IAM and public visibility independently of CORS.",
      [
        select("identity", "Caller", ["Anonymous", "Workload"]),
        select("method", "Request", ["Read", "Write"]),
      ],
      (v) => {
        const allowed =
          (v.method === "Read" && current.access === "Public") ||
          (v.identity === "Workload" &&
            workload &&
            (v.method === "Read" || workload.access === "Read and write"));
        return inspect(
          "Object permission checked",
          current.name + "/sample.pdf",
          {
            facts: {
              Access: allowed ? "Allowed" : "Denied",
              Principal:
                v.identity === "Anonymous"
                  ? v.identity
                  : workload?.identity || "Not attached",
            },
          },
        );
      },
      { roles: readers, readOnly: true },
    ),
    action(
      "bucket-cors",
      "Edit CORS",
      "Automatic origins come from attached environments. Custom rules never grant access to objects.",
      [
        text("origins", "Custom HTTPS origins", cors.origins.join(", "), {
          optional: true,
        }),
        text("methods", "Allowed methods", cors.methods.join(", ")),
        text("headers", "Allowed headers", cors.headers.join(", "), {
          optional: true,
        }),
        text("expose", "Exposed headers", cors.expose.join(", "), {
          optional: true,
        }),
        number("age", "Preflight lifetime in seconds", cors.age, 0, 86400),
        toggle("wildcard", "Approve all origins"),
      ],
      (v) => {
        const custom = origins(v.origins, true);
        ensure(
          !custom.includes("*") || (v.wildcard && custom.length === 1),
          "Review the wildcard separately from named origins.",
        );
        const methods = pieces(v.methods).map((x) => x.toUpperCase());
        ensure(
          methods.length && methods.every((x) => verbs.includes(x)),
          "Check the HTTP method list.",
        );
        current.cors = {
          origins: custom,
          methods: [...new Set(methods)],
          headers: headers(v.headers),
          expose: headers(v.expose),
          age: v.age,
        };
        return result(
          "CORS configuration verified",
          "Object visibility remains " + current.access.toLowerCase() + ".",
          {
            facts: {
              Included: automatic.join(", ") || "None",
              Custom: custom.join(", ") || "None",
              Methods: methods.join(", "),
            },
          },
        );
      },
      {
        roles: admin,
        preview: (v) => ({
          target: current.name,
          warnings: v.origins.includes("*")
            ? [
                "Browsers on any origin could read an otherwise authorized response.",
              ]
            : [],
          changes: { "Inherited origins": automatic.join(", ") || "None" },
        }),
      },
    ),
    action(
      "bucket-preflight",
      "Test preflight",
      "Compare a browser origin, request method and header list against the effective rule.",
      [
        text("origin", "Browser origin", automatic[0] || "https://portal.test"),
        select("method", "Method", verbs),
        text("headers", "Request headers", "content-type", { optional: true }),
      ],
      (v) => {
        ensure(
          origins(v.origin).length === 1,
          "Enter exactly one HTTPS origin.",
        );
        const allowed =
          (originsList.includes("*") || originsList.includes(v.origin)) &&
          cors.methods.includes(v.method) &&
          headers(v.headers).every((h) => cors.headers.includes(h));
        return inspect(
          "Preflight evaluated",
          "Object access still requires its own authorization.",
          {
            facts: {
              CORS: allowed ? "Allowed" : "Denied",
              Exposed: cors.expose.join(", ") || "None",
              Age: String(cors.age),
              Visibility: current.access,
            },
          },
        );
      },
      { roles: readers, readOnly: true },
    ),
    action(
      "bucket-key",
      "Review client access",
      "Prefer workload identity. Only a client without identity support can receive an isolated test key. Permissions are fixed at creation.",
      [
        select("identity", "Workload identity", ["Available", "Unsupported"]),
        text("key", "Key name", "partner-read"),
        select("access", "Permission", ["Read only", "Read and write"]),
        select("replace", "Replace", [
          "None",
          ...current.keys.filter((k) => k.active).map((k) => k.name),
        ]),
      ],
      (v) => {
        ensure(
          v.identity === "Unsupported",
          "Use workload identity through Shared resources instead.",
        );
        ensure(slug(v.key), "Use a short client key label.");
        ensure(
          !current.keys.some((k) => k.name === v.key),
          "Do not reuse a key label.",
          409,
        );
        if (v.replace !== "None") {
          const old = selected(current.keys, v.replace);
          ensure(old.active, "This key was already revoked.", 409);
          old.active = false;
        }
        current.keys.push({ name: v.key, access: v.access, active: true });
        return result(
          "Client policy verified",
          "Only an access label was created. No secret key was generated.",
          {
            facts: {
              Bucket: current.name,
              Permission: v.access,
              Retired: v.replace,
            },
          },
        );
      },
      { roles: admin, preview: () => ({ target: current.name }) },
    ),
    action(
      "bucket-client",
      "Test client policy",
      "Check a simulated key without exposing any credential.",
      [
        select(
          "key",
          "Client key",
          current.keys.map((k) => k.name),
        ),
        select("method", "Method", ["GET", "PUT"]),
      ],
      (v) => {
        const k = selected(current.keys, v.key);
        return inspect("Client permission checked", current.name, {
          facts: {
            Access: !k.active
              ? "Revoked"
              : v.method === "GET" || k.access === "Read and write"
                ? "Allowed"
                : "Denied",
          },
        });
      },
      {
        roles: admin,
        readOnly: true,
        disabled: current.keys.length ? undefined : "No sandbox keys.",
      },
    ),
    action(
      "bucket-revoke",
      "Revoke client",
      "Remove an independent client grant. Workload bindings do not change.",
      [
        select(
          "key",
          "Client",
          current.keys.filter((k) => k.active).map((k) => k.name),
        ),
      ],
      (v) => {
        const key = selected(current.keys, v.key);
        key.active = false;
        return result(
          "Client revoked",
          "The workload identity mapping is unchanged.",
        );
      },
      {
        roles: admin,
        destructive: true,
        disabled: current.keys.some((k) => k.active)
          ? undefined
          : "No active client keys.",
      },
    ),
  ];
  return [
    {
      id: "buckets",
      group: "Data",
      title: "Buckets",
      description:
        ctx.scope.project +
        " / " +
        current.name +
        " · " +
        current.location +
        " · " +
        current.region,
      facts: {
        Visibility: current.access,
        Retention: current.retention + " days",
        Expiry: current.expiry + " days",
        Identity: workload?.identity || "Not attached",
      },
      sections: [
        section(
          "Inventory",
          d.buckets.map((b) =>
            row(
              b.name,
              {
                Bucket: b.name,
                Location: b.region,
                Visibility: b.access,
                Clients: String(permitted(ctx, b).length),
              },
              { links: [launch("Inspect", "bucket-open", { name: b.name })] },
            ),
          ),
        ),
        section("Cross-origin policy", [
          row(
            "rule",
            {
              Inherited: automatic.join(", ") || "None",
              Custom: cors.origins.join(", ") || "None",
              Methods: cors.methods.join(", "),
            },
            {
              details: cors,
              status: cors.origins.includes("*") ? "All origins" : "Restricted",
            },
          ),
        ]),
        ...(ctx.role === "admin"
          ? [
              section(
                "Client keys",
                current.keys.map((k) =>
                  row(
                    k.name,
                    { Name: k.name, Access: k.access },
                    { status: k.active ? "Active" : "Revoked" },
                  ),
                ),
              ),
            ]
          : []),
      ],
      actions,
      links: [go("Workload bindings", "resources")],
    },
  ];
}
