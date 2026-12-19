import { randomUUID } from "node:crypto";
import {
  action,
  admin,
  ensure,
  go,
  launch,
  manage,
  now,
  result,
  row,
  section,
  select,
  text,
} from "../../server/lab/kit.js";
import { dbInstance, readied, selected, unique } from "./model.js";
export function recovery(ctx, d, local, db) {
  const target = ctx.scope.project + "/" + db.name;
  const pg = db.engine === "Serverless Postgres";
  const restores = d.databases.filter((x) => x.restore?.source === db.name);
  const current = restores.filter((x) => x.status === "Restoring");
  const eligible = restores.filter(
    (x) => x.status === "Ready" && !Object.keys(x.clients).length,
  );
  const completed = eligible.filter((x) => x.restore.exported);
  const options = (list) =>
    select(
      "target",
      "Recovery instance",
      list.map((r) => r.name),
    );
  const name = text("name", "New instance name", "recovery-copy");
  const fields = pg
    ? [
        text("point", "Restore point in UTC", db.window.latest, {
          description:
            db.window.earliest + " to " + db.window.latest + " · ISO 8601 UTC",
        }),
        name,
      ]
    : [
        select(
          "backup",
          "Snapshot",
          db.snapshots.map((x) => x.name),
        ),
        name,
      ];
  function source(v) {
    readied(db);
    unique(d, v.name);
    if (pg) {
      const utc = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(
        v.point,
      );
      const time = Date.parse(v.point);
      ensure(
        utc &&
          Number.isFinite(time) &&
          new Date(time).toISOString() ===
            utc[1] + "." + (utc[2] || "").padEnd(3, "0") + "Z",
        "Choose a valid calendar timestamp in UTC ending with Z.",
      );
      ensure(
        time >= Date.parse(db.window.earliest) &&
          time <= Date.parse(db.window.latest),
        "Choose a UTC timestamp within the recoverable window.",
      );
      const dataset = [...(db.history || [])]
        .reverse()
        .filter((entry) => Date.parse(entry.at) <= time)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
      ensure(dataset, "No dataset is available at this restore point.", 409);
      return {
        name: v.point,
        records: dataset.records,
        schemas: dataset.schemas,
      };
    }
    return selected(db.snapshots, v.backup);
  }
  const actions = [];
  if (!pg)
    actions.push(
      action(
        "db-snapshot",
        "Create snapshot",
        "Capture an isolated sample of the selected database without copying credentials.",
        [
          text("name", "Snapshot name", "before-release"),
          text("note", "Description", "", { optional: true }),
        ],
        (v) => {
          readied(db);
          ensure(
            /^[a-z][a-z0-9-]{2,39}$/.test(v.name),
            "Use a unique snapshot slug.",
          );
          ensure(
            !db.snapshots.some((x) => x.name === v.name),
            "Snapshot already exists.",
            409,
          );
          db.snapshots.unshift({
            ...v,
            time: now(),
            records: db.records,
            schemas: [...db.schemas],
          });
          return result(
            "Snapshot ready",
            "The backup matches the source schema and record count.",
            {
              facts: {
                Snapshot: v.name,
                Source: target,
                Records: String(db.records),
              },
            },
          );
        },
      ),
    );
  actions.push(
    action(
      "db-restore",
      pg ? "Restore to time" : "Restore snapshot",
      "Create a new billed instance in the source region. Serving data and connections are never overwritten.",
      fields,
      (v) => {
        const snapshot = source(v);
        const clone = dbInstance(v.name, db.engine, db.region, db.storage);
        Object.assign(clone, {
          tier: db.tier,
          records: 0,
          schemas: [],
          status: "Restoring",
          restore: {
            source: db.name,
            backup: snapshot.name,
            id: randomUUID(),
            expected: snapshot.records,
            schemas: [...snapshot.schemas],
            temporaryAccess: false,
            created: now(),
          },
        });
        d.databases.push(clone);
        return result(
          "Recovery submitted",
          "Reconcile the target before considering attachment.",
          {
            status: "pending",
            facts: {
              Operation: clone.restore.id,
              Backup: snapshot.name,
              Target: clone.name,
              Source: target,
            },
            links: [
              launch("Verify recovery", "db-reconcile", { target: clone.name }),
            ],
          },
        );
      },
      {
        disabled:
          !pg && !db.snapshots.length ? "Create a snapshot first." : undefined,
        preview: (v) => ({
          target: ctx.scope.project + "/" + v.name,
          changes: {
            Source: target,
            Region: db.region,
            Backup: source(v).name,
            Mode: "New isolated instance",
            Cost: db.tier + " plus " + db.storage + " GB storage",
          },
          warnings: [
            "The recovery instance incurs a separate simulated charge. No clients will move.",
          ],
        }),
      },
    ),
    action(
      "db-reconcile",
      "Verify recovery",
      "Compare an operation result with the target dataset before allowing access.",
      [
        options(current),
        select("observation", "Target observation", [
          "Matches",
          "Still running",
          "Mismatch",
          "Operation failed",
        ]),
      ],
      (v) => {
        const clone = selected(current, v.target);
        const r = clone.restore;
        if (v.observation === "Operation failed") {
          clone.status = "Failed";
          return result(
            "Recovery failed",
            "Source unaffected. Remove the failed copy separately.",
            { status: "pending" },
          );
        }
        if (v.observation !== "Matches")
          return result(
            "Recovery not verified",
            v.observation === "Mismatch"
              ? "Record count differs. Attachment remains blocked."
              : "Provider is still applying the backup.",
            {
              status: "pending",
              facts: { Operation: r.id, Expected: String(r.expected) },
            },
          );
        clone.records = r.expected;
        clone.schemas = [...r.schemas];
        clone.status = "Ready";
        r.verified = now();
        clone.window = { earliest: r.verified, latest: r.verified };
        clone.history = [
          {
            at: r.verified,
            records: clone.records,
            schemas: [...clone.schemas],
          },
        ];
        return result(
          "Recovered data verified",
          "Source preserved. Review any new attachment independently.",
          {
            facts: {
              Target: clone.name,
              Operation: r.id,
              Records: String(clone.records),
              Schemas: clone.schemas.join(", "),
            },
            links: [go("Review attachment", "resources")],
          },
        );
      },
      { disabled: current.length ? undefined : "No pending recovery." },
    ),
    action(
      "db-export",
      "Export verified copy",
      "Use an approved private export identity. The serving database and its users are excluded.",
      [
        options(eligible),
        {
          kind: "toggle",
          key: "approved",
          label: "Temporary export access approved",
          value: false,
        },
        select("method", "Transfer", ["Native export", "Private client"]),
      ],
      (v) => {
        const clone = selected(eligible, v.target);
        ensure(
          v.approved && clone.restore.verified,
          "Confirm access and dataset verification.",
        );
        ensure(
          clone.restore.expected === clone.records,
          "Exported record count differs.",
          409,
        );
        clone.restore.exported = {
          id: randomUUID(),
          records: clone.records,
          method: v.method,
        };
        clone.restore.temporaryAccess = false;
        return result(
          "Sandbox export verified",
          "The simulated manifest matches the restored dataset. Temporary access was removed. No live data was exported.",
          {
            facts: {
              Backup: clone.restore.backup,
              Copy: clone.name,
              Manifest: clone.restore.exported.id,
              Records: String(clone.records),
              Access: "Removed",
            },
          },
        );
      },
      {
        roles: admin,
        disabled: eligible.length
          ? undefined
          : "Verify an unattached copy first.",
      },
    ),
    action(
      "db-cleanup",
      "Remove recovery copy",
      "Remove an exported or failed copy only. Keep source data and the backup.",
      [
        options([
          ...completed,
          ...restores.filter((x) => x.status === "Failed"),
        ]),
        text("confirm", "Type the recovery instance name"),
      ],
      (v) => {
        const clone = selected(restores, v.target);
        ensure(
          clone.name === v.confirm &&
            clone !== db &&
            !Object.keys(clone.clients).length &&
            !clone.restore.temporaryAccess,
          "Check the exact recovery target, attachments and temporary access.",
        );
        ensure(
          !d.databases.some((x) => x.restore?.source === clone.name),
          "A dependent recovery still references this copy.",
          409,
        );
        d.databases.splice(d.databases.indexOf(clone), 1);
        return result(
          "Temporary instance removed",
          "The source and its consumers remain unchanged.",
          { facts: { Source: target, Access: "Removed", Deleted: clone.name } },
        );
      },
      {
        roles: admin,
        destructive: true,
        disabled:
          completed.length || restores.some((x) => x.status === "Failed")
            ? undefined
            : "No eligible copy.",
      },
    ),
  );
  return {
    id: "backups",
    title: "Backups & recovery",
    group: "Data",
    roles: manage,
    description: target + " · " + db.region + " · New recovery instances only.",
    facts: {
      Retention: db.retention + " days",
      Source: db.name,
      ...(pg
        ? { Earliest: db.window.earliest, Latest: db.window.latest }
        : { "Latest snapshot": db.snapshots[0]?.time || "None" }),
    },
    sections: [
      ...(!pg
        ? [
            section(
              "Snapshots",
              db.snapshots.map((b) =>
                row(
                  b.name,
                  { Name: b.name, Created: b.time, Description: b.note || "—" },
                  {
                    links: [
                      launch("Restore", "db-restore", { backup: b.name }),
                    ],
                  },
                ),
              ),
            ),
          ]
        : []),
      section(
        "Recovery operations",
        restores.map((r) =>
          row(
            r.name,
            {
              Target: r.name,
              Source: r.restore.backup,
              Operation: r.restore.id,
              Consumers: String(Object.keys(r.clients).length),
            },
            { status: r.status, details: r.restore },
          ),
        ),
        { empty: "No recovery copies of this source." },
      ),
    ],
    actions,
    links: [go("Database details", "databases")],
  };
}
