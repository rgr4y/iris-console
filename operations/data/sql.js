import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  manage,
  now,
  number,
  option,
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
  dbInstance,
  permitted,
  readied,
  recordDataset,
  unique,
} from "./model.js";

const tiers = ["2 vCPU · 8 GiB", "4 vCPU · 16 GiB", "8 vCPU · 28 GiB"];
const pg = "Serverless Postgres";
const bounds = () => [
  number("minimum", "Minimum compute units", 1, 0, 8),
  number("maximum", "Maximum compute units", 4, 1, 16),
];
const capacity = (v) =>
  ensure(
    v.minimum <= v.maximum &&
      Number.isInteger(v.maximum) &&
      Number.isInteger(v.minimum),
    "Choose whole minimum and maximum units in ascending order.",
  );
const creationFields = [
  text("name", "Instance name", "signing-db"),
  select("engine", "Engine", ["MySQL 8.4", pg]),
  select("region", "Region", ["us-west1", "us-east1"]),
  select("tier", "Machine preset", tiers),
  number("storage", "Allocated storage in GB", 100, 20, 2000),
  number("retention", "Backup retention in days", 7, 1, 35),
  ...bounds().map((f) => ({ ...f, when: { key: "engine", value: pg } })),
];
export function databaseViews(ctx, d, local, db) {
  const host = db.name,
    clients = permitted(ctx, db);
  const project = ctx.scope.project;
  const target = "projects/" + project + "/instances/" + host;
  const capacityFields = [
    number("storage", "Storage in GB", db.storage, db.storage, 5000),
    toggle("auto", "Enable automatic growth", db.auto),
    number("cap", "Growth limit in GB", db.cap, db.storage, 5000),
    select("tier", "Compute tier", tiers, db.tier),
  ];
  const upgrades = [];
  if (db.engine === "MySQL 8.0") {
    if (!db.upgrade)
      upgrades.push(
        action(
          "db-upgrade",
          "Schedule engine upgrade",
          "Review the interruption. A backup and a maintenance window are required before starting.",
          [toggle("backup", "I verified an eligible backup")],
          (v) => {
            readied(db);
            ensure(
              v.backup && db.snapshots.length,
              "Verify an eligible backup before scheduling.",
            );
            db.upgrade = "Scheduled";
            return result(
              "Upgrade scheduled",
              db.maintenance +
                " is the start of the window, not a completion time.",
              {
                status: "pending",
                facts: { Target: target, Engine: "MySQL 8.0 → 8.4" },
              },
            );
          },
          {
            roles: admin,
            destructive: true,
            preview: () => ({
              target,
              changes: {
                Window: db.maintenance,
                Consumers:
                  clients.map((x) => x.environment).join(", ") || "None",
              },
              warnings: [
                "Connections will restart. Verify each application before resuming work.",
              ],
            }),
          },
        ),
      );
    else
      upgrades.push(
        action(
          "db-upgrade-check",
          "Check upgrade",
          "Track interruption and client reconnection separately from the scheduled time.",
          [
            select(
              "step",
              "Observed stage",
              db.upgrade === "Scheduled"
                ? ["Window opened"]
                : ["Healthy", "Failed"],
            ),
          ],
          (v) => {
            if (v.step === "Window opened") {
              db.status = "Maintenance";
              db.upgrade = "Applying";
              return result(
                "Upgrade started",
                "Wait for engine and client health before marking complete.",
                { status: "pending" },
              );
            }
            ensure(
              db.upgrade === "Applying",
              "Wait for the maintenance window.",
              409,
            );
            if (v.step === "Healthy") db.engine = "MySQL 8.4";
            delete db.upgrade;
            db.status = "Ready";
            return result(
              v.step === "Healthy"
                ? "Engine upgrade verified"
                : "Upgrade failed · baseline restored",
              "The engine version and attached client health were rechecked.",
              {
                facts: {
                  Engine: db.engine,
                  State: db.status,
                  Clients: clients.length + " passed",
                },
              },
            );
          },
          { roles: admin },
        ),
      );
  }
  const database = {
    id: "databases",
    group: "Data",
    title: "Databases",
    description: target + " · " + db.region,
    status: db.status,
    tone: db.status === "Ready" ? "success" : "warning",
    facts: {
      Engine: db.engine,
      Usage: db.used + " / " + db.storage + " GB",
      Limit: db.auto ? db.cap + " GB" : "Manual",
      Tier: db.tier,
      Access: db.exposure,
      Backups: db.retention + " days",
    },
    sections: [
      section("Capacity and availability", [
        row(
          db.name,
          {
            Instance: db.name,
            Region: db.region,
            "Used now": Math.round((db.used / db.storage) * 100) + "%",
            Window: db.maintenance,
          },
          {
            status: db.upgrade || db.status,
            details: {
              target,
              engine: db.engine,
              sizeGB: db.storage,
              maximumGB: db.cap,
              useGB: db.used,
              auto: db.auto,
              sleep: db.sleep,
              maintenance: db.maintenance,
              exposure: db.exposure,
            },
          },
        ),
      ]),
      section(
        "Recorded alerts",
        db.signal
          ? [
              row(
                "growth",
                {
                  Instance: db.name,
                  Recorded: db.signal.at,
                  Threshold: db.signal.threshold + "%",
                  "Usage then": db.signal.usage + "%",
                },
                { links: [launch("Review capacity", "db-capacity")] },
              ),
            ]
          : [],
      ),
      section(
        "Attached environments",
        clients.map((s) =>
          row(
            s.id,
            {
              Environment: s.environment,
              Service: s.resource,
              Credential: "v" + db.clients[s.id].version,
            },
            {
              status:
                db.clients[s.id].version === db.version
                  ? "Current"
                  : "Redeploy needed",
            },
          ),
        ),
        { empty: "No workloads connected." },
      ),
    ],
    actions: [
      action(
        "db-new",
        "Create instance",
        "Provision an unattached sandbox instance with automatic backups and private access.",
        creationFields,
        (v) => {
          unique(d, v.name);
          ensure(
            Number.isInteger(v.storage) && Number.isInteger(v.retention),
            "Use whole days and storage units.",
          );
          const item = dbInstance(v.name, v.engine, v.region, v.storage);
          Object.assign(item, { tier: v.tier, retention: v.retention });
          item.window.earliest = item.window.latest;
          item.history[0].at = item.window.latest;
          if (v.engine === pg) {
            capacity(v);
            item.minimum = v.minimum;
            item.maximum = v.maximum;
          }
          d.databases.push(item);
          return result(
            "Instance ready",
            "Attach as a separate step. No environment was changed.",
            {
              facts: {
                Identity: project + "/" + item.name,
                Placement: item.region,
                Eligibility:
                  item.region === ctx.scope.region
                    ? "Same region"
                    : "Region mismatch",
              },
              links: [launch("Inspect", "db-open", { instance: v.name })],
            },
          );
        },
        {
          preview: (v) => ({
            target: project + "/" + v.name,
            changes: {
              Backups: v.retention + " days",
              Endpoint: "Private",
              Attachment: "None",
            },
          }),
        },
      ),
      action(
        "db-capacity",
        "Resize instance",
        "Storage cannot be reduced. Review tier changes and the growth ceiling.",
        capacityFields,
        (v) => {
          readied(db);
          ensure(
            v.storage >= db.storage &&
              v.cap >= v.storage &&
              Number.isInteger(v.cap) &&
              Number.isInteger(v.storage),
            "Maximum must cover the current and proposed allocation.",
          );
          const restart = db.tier !== v.tier;
          Object.assign(db, v);
          return result(
            "Capacity verified",
            restart
              ? "Tier restarted and dependent health checks passed."
              : "The instance stayed available.",
            {
              facts: {
                Allocated: db.storage + " GB",
                Maximum: db.cap + " GB",
                Tier: db.tier,
              },
            },
          );
        },
        {
          roles: admin,
          preview: (v) => ({
            target,
            changes: {
              Storage: db.storage + " → " + v.storage + " GB",
              Tier: db.tier + " → " + v.tier,
            },
            warnings: [
              "Storage growth is irreversible.",
              ...(v.tier !== db.tier
                ? ["A tier change restarts connections."]
                : []),
            ],
          }),
        },
      ),
      action(
        "db-grow",
        "Evaluate growth",
        "Apply the reference simulation at 90% utilization. Round growth to 5 GB, at most once in six hours. Actual provider thresholds are unverified.",
        [],
        () => {
          readied(db);
          ensure(
            db.auto && db.used / db.storage >= 0.9 && db.cap > db.storage,
            "Usage is below threshold, automatic growth is off or the cap was reached.",
            409,
          );
          ensure(
            !db.lastGrowth || Date.now() - db.lastGrowth >= 21600000,
            "Growth is in the six-hour cooldown.",
            409,
          );
          db.storage = Math.min(db.cap, Math.ceil((db.storage * 1.5) / 5) * 5);
          db.lastGrowth = Date.now();
          return result(
            "Allocation verified",
            "The configured maximum was enforced. Service stayed available.",
            { facts: { Allocated: db.storage + " GB", Health: db.status } },
          );
        },
        {
          roles: admin,
          preview: () => ({
            target,
            changes: {
              Proposed:
                Math.min(db.cap, Math.ceil((db.storage * 1.5) / 5) * 5) + " GB",
            },
          }),
        },
      ),
      action(
        "db-maintenance",
        "Maintenance & endpoint",
        "Region is fixed. Changing exposure restarts connections. Review all affected workloads.",
        [
          select(
            "maintenance",
            "Window starts",
            ["Sunday 03:00 UTC", "Saturday 08:00 UTC", "Wednesday 06:00 UTC"],
            db.maintenance,
          ),
          select("exposure", "Endpoint", ["Private", "Public"], db.exposure),
          toggle("sleep", "Suspend while idle", db.sleep),
          toggle("approval", "Public exposure exception reviewed"),
        ],
        (v) => {
          readied(db);
          ensure(
            v.exposure !== "Public" || v.approval,
            "Review the public exposure exception before applying.",
          );
          const change = v.exposure !== db.exposure;
          db.maintenance = v.maintenance;
          db.sleep = v.sleep;
          db.exposure = v.exposure;
          return result(
            "Instance settings verified",
            change
              ? "Restart completed in the fixture. Rechecked application access."
              : "No endpoint interruption.",
            {
              facts: {
                Region: db.region,
                Exposure: db.exposure,
                Consumers: String(clients.length),
              },
            },
          );
        },
        {
          roles: admin,
          destructive: true,
          preview: (v) => ({
            target,
            warnings:
              v.exposure === "Public"
                ? [
                    "The endpoint becomes reachable outside the private network.",
                  ]
                : [],
            changes: {
              Consumers: clients.map((x) => x.resource).join(", ") || "None",
              Region: db.region,
            },
          }),
        },
      ),
      ...upgrades,
      ...(db.engine === pg
        ? [
            action(
              "db-postgres",
              "Postgres capacity",
              "Set compute bounds or suspend the selected database. Clients cannot connect while it sleeps.",
              [
                select("mode", "Change", ["Resize", "Suspend", "Resume"]),
                ...bounds().map((f) => ({
                  ...f,
                  value: db[f.key],
                  when: { key: "mode", value: "Resize" },
                })),
              ],
              (v) => {
                if (v.mode === "Resize") {
                  readied(db);
                  capacity(v);
                  db.minimum = v.minimum;
                  db.maximum = v.maximum;
                } else if (v.mode === "Suspend") {
                  readied(db);
                  db.status = "Suspended";
                } else {
                  ensure(
                    db.status === "Suspended",
                    "Only suspended instances can resume.",
                    409,
                  );
                  db.status = "Ready";
                }
                return result(
                  "Postgres state verified",
                  db.status === "Ready"
                    ? "Synthetic connection probe passed."
                    : "Connections paused.",
                  {
                    facts: {
                      State: db.status,
                      Capacity: db.minimum + "–" + db.maximum + " units",
                      Clients: String(clients.length),
                    },
                  },
                );
              },
              { roles: admin, destructive: true },
            ),
          ]
        : []),
    ],
    links: [
      go("Database users", "db-users"),
      go("Backups", "backups"),
      go("Attachments", "resources"),
    ],
  };
  const eligibleUsers = db.users.filter((user) => !user.revoked);
  const userField = select(
    "user",
    "User",
    eligibleUsers.map((user) => user.user),
  );
  const grantFields = [
    select("access", "Permission", ["Read only", "Read and write"]),
    text("databases", "Database names", "", {
      description: "Comma-separated names from " + db.schemas.join(", "),
    }),
  ];
  const grantResult = select("provider", "Grant result", [
    "Complete",
    "Partial failure",
  ]);
  const confirmGrants = toggle(
    "confirm",
    "I reviewed the exact database grants",
  );
  function selectedUser(name) {
    readied(db);
    const user = eligibleUsers.find((entry) => entry.user === name);
    ensure(user, "Choose a dedicated user on this instance.", 404);
    return user;
  }
  function checkedGrant(v) {
    const schemas = v.databases.split(",").map((name) => name.trim());
    ensure(
      v.confirm &&
        new Set(schemas).size === schemas.length &&
        schemas.every((name) => db.schemas.includes(name)),
      "Review the selected databases and confirm the exact grants.",
    );
    return schemas;
  }
  const grantSummary = (access, schemas) => ({
    Permission: access,
    Databases: schemas.join(", ") || "None",
  });
  function updateUser(v, revoke) {
    const user = selectedUser(v.user);
    const schemas = revoke ? [] : checkedGrant(v);
    if (v.provider === "Partial failure")
      return result(
        "Grant change failed",
        "The fixture rolled back the incomplete change. The previous grants are still in effect.",
        { status: "failed", facts: { Instance: target, User: v.user } },
      );
    user.active = !revoke;
    user.revoked = revoke;
    user.schemas = schemas;
    if (!revoke) user.access = v.access;
    return result(
      revoke ? "User access revoked" : "User grants verified",
      "Use Test access to review the resulting permissions.",
      {
        facts: {
          Instance: target,
          User: v.user,
          Databases: schemas.join(", ") || "None",
        },
      },
    );
  }
  function reviewGrant(v, revoke) {
    const user = selectedUser(v.user);
    return {
      target,
      changes: {
        Principal: user.user,
        Before: grantSummary(user.active ? user.access : "None", user.schemas),
        After: grantSummary(
          revoke ? "Revoked" : v.access,
          revoke ? [] : checkedGrant(v),
        ),
      },
    };
  }
  const users = {
    id: "db-users",
    group: "Data",
    title: "Database users",
    description: target + " · Access changes are restricted to this instance.",
    roles: manage,
    facts: {
      "Default connection": "v" + db.version,
      "Pending clients": String(
        clients.filter((s) => db.clients[s.id].version !== db.version).length,
      ),
    },
    sections: [
      section(
        "Databases",
        db.schemas.map((name) => row(name, { Database: name, Instance: host })),
      ),
      section(
        "Dedicated users",
        db.users.map((u) =>
          row(
            u.user,
            {
              User: u.user,
              Access: u.active ? u.access : "None",
              Databases: u.schemas.join(", "),
              Version: "v" + u.version,
            },
            {
              status: u.revoked
                ? "Revoked"
                : u.active
                  ? "Granted"
                  : "Incomplete",
              tone: u.active ? "success" : "warning",
            },
          ),
        ),
        { empty: "No dedicated users." },
      ),
      section(
        "Default user consumers",
        clients.map((s) =>
          row(
            s.id,
            { Workload: s.resource, Version: "v" + db.clients[s.id].version },
            {
              status:
                db.clients[s.id].version === db.version
                  ? "Current"
                  : "Redeploy needed",
            },
          ),
        ),
      ),
    ],
    actions: [
      action(
        "db-add-schema",
        "Add database",
        "Create an empty database on the selected instance.",
        [text("name", "Database name", "reports")],
        (v) => {
          readied(db);
          ensure(slug(v.name), "Use a database slug.");
          ensure(!db.schemas.includes(v.name), "Database already exists.", 409);
          db.schemas.push(v.name);
          recordDataset(db);
          return result("Database created", host + " / " + v.name);
        },
        { roles: admin },
      ),
      action(
        "db-user",
        "Create user",
        "Grant only the named databases. Passwords remain outside the console.",
        [
          text("user", "Username", "reporting"),
          ...grantFields,
          grantResult,
          confirmGrants,
        ],
        (v) => {
          readied(db);
          const schemas = checkedGrant(v);
          ensure(slug(v.user), "Use a valid username.");
          ensure(
            !db.users.some((u) => u.user === v.user),
            "Username already exists.",
            409,
          );
          const active = v.provider === "Complete";
          db.users.push({
            user: v.user,
            access: v.access,
            schemas: active ? schemas : [],
            version: 1,
            active,
          });
          return result(
            active
              ? "Principal and grants verified"
              : "Partial grant · user disabled",
            active
              ? "Use the access probe to confirm the privilege boundary."
              : "Grant verification failed. No access is enabled.",
            {
              status: active ? "verified" : "pending",
              facts: {
                Instance: target,
                User: v.user,
                Databases: active ? schemas.join(", ") : "None",
              },
            },
          );
        },
        {
          roles: admin,
          preview: (v) => ({
            target,
            changes: {
              Principal: v.user,
              Permission: v.access,
              Databases: v.databases,
            },
          }),
        },
      ),
      action(
        "db-user-update",
        "Update user grants",
        "Replace this dedicated user's grants on the selected instance.",
        [userField, ...grantFields, grantResult, confirmGrants],
        (v) => updateUser(v, false),
        {
          roles: admin,
          disabled: eligibleUsers.length
            ? undefined
            : "Create a dedicated user first.",
          preview: (v) => reviewGrant(v, false),
        },
      ),
      action(
        "db-user-revoke",
        "Revoke user access",
        "Revoke all grants for this dedicated user on the selected instance.",
        [userField, grantResult],
        (v) => updateUser(v, true),
        {
          roles: admin,
          destructive: true,
          disabled: eligibleUsers.length
            ? undefined
            : "No dedicated users are eligible for revocation.",
          preview: (v) => reviewGrant(v, true),
        },
      ),
      action(
        "db-user-test",
        "Test access",
        "Evaluate the selected database and method without issuing a database query.",
        [
          select(
            "user",
            "User",
            db.users.map((x) => x.user),
          ),
          select("schema", "Database", db.schemas),
          select("method", "Operation", ["Read", "Write"]),
        ],
        (v) => {
          const u = db.users.find((x) => x.user === v.user);
          const ok =
            u?.active &&
            u.schemas.includes(v.schema) &&
            (v.method === "Read" || u.access === "Read and write");
          return inspect("Grant evaluated", target, {
            facts: {
              Decision: ok ? "Allowed" : "Denied",
              Database: v.schema,
              Method: v.method,
            },
          });
        },
        {
          roles: manage,
          readOnly: true,
          disabled: db.users.length
            ? undefined
            : "Create a dedicated user first.",
        },
      ),
      action(
        "db-rotate",
        "Rotate default credential",
        "Change only the default connection version. Redeploy each consumer separately.",
        [],
        () => {
          readied(db);
          ensure(
            !db.upgrade &&
              !clients.some((x) => db.clients[x.id].version !== db.version),
            "Wait for pending maintenance or consumers.",
            409,
          );
          db.version++;
          return result(
            "Default version rotated",
            "Dedicated user versions are unchanged.",
            {
              facts: {
                Version: "v" + db.version,
                "Awaiting deployment": String(clients.length),
              },
            },
          );
        },
        {
          roles: admin,
          destructive: true,
          preview: () => ({
            target,
            changes: {
              Consumers: clients.map((s) => s.resource).join(", ") || "None",
              Version: "v" + db.version + " → v" + (db.version + 1),
            },
          }),
        },
      ),
      action(
        "db-consumer",
        "Deploy credential",
        "Move one consumer to the new version only after a successful probe.",
        [
          select(
            "client",
            "Consumer",
            clients.map((s) => option(s.id, s.environment + " · " + s.app)),
          ),
          select("probe", "Connection", ["Connected", "Refused"]),
        ],
        (v) => {
          readied(db);
          ensure(
            v.probe === "Connected",
            "Probe failed. Consumer retained its previous reference.",
            409,
          );
          ensure(
            clients.some((s) => s.id === v.client),
            "Unknown consumer.",
            403,
          );
          db.clients[v.client].version = db.version;
          return result("Consumer reconnected", v.client, {
            facts: { Version: "v" + db.clients[v.client].version },
          });
        },
        { disabled: clients.length ? undefined : "No clients attached." },
      ),
    ],
    links: [go("Instances", "databases")],
  };
  return [database, users];
}
