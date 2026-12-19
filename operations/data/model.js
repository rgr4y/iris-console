import { ensure, now, option, slug } from "../../server/lab/kit.js";
export const dates = () => ({
  latest: now(),
  earliest: new Date(Date.now() - 7 * 86400000).toISOString(),
});
export const recordDataset = (db, at = now()) => {
  db.history.push({ at, records: db.records, schemas: [...db.schemas] });
  db.window.latest = at;
};
export const dbInstance = (
  name,
  engine,
  region = "us-west1",
  storage = 100,
) => {
  const window = dates();
  return {
    name,
    engine,
    region,
    kind: "Database",
    storage,
    used: Math.floor(storage * 0.32),
    cap: storage * 2,
    auto: true,
    tier: "2 vCPU · 8 GiB",
    maintenance: "Sunday 03:00 UTC",
    exposure: "Private",
    sleep: false,
    status: "Ready",
    version: 1,
    schemas: ["app"],
    users: [],
    clients: {},
    snapshots: [],
    minimum: 1,
    maximum: 4,
    retention: 7,
    records: 1246,
    window,
    history: [{ at: window.earliest, records: 1246, schemas: ["app"] }],
  };
};
export function bucket(name, region, location) {
  return {
    kind: "Bucket",
    name,
    region,
    location,
    status: "Ready",
    access: "Private",
    clients: {},
    keys: [],
    retention: 7,
    expiry: 90,
    cors: {
      origins: [],
      methods: ["GET"],
      headers: ["content-type"],
      expose: ["etag"],
      age: 300,
    },
  };
}
export const socketApp = (name, origins) => ({
  name,
  origins,
  ping: 30,
  timeout: 75,
  connections: 0,
  messages: 0,
  limit: 100,
});
export function initialize(ctx) {
  const mysql = dbInstance("mysql-main", "MySQL 8.0", "us-west1", 500);
  Object.assign(mysql, {
    used: 460,
    tier: "8 vCPU · 28 GiB",
    signal: { at: now(), usage: 92, threshold: 90 },
    snapshots: [
      {
        name: "nightly",
        time: now(),
        note: "Scheduled backup",
        records: mysql.records,
        schemas: ["app"],
      },
    ],
  });
  const pg = dbInstance("reports-pg", "Serverless Postgres");
  pg.history = [
    { at: pg.window.earliest, records: 1200, schemas: ["app"] },
    {
      at: new Date(Date.parse(pg.window.latest) - 86400000).toISOString(),
      records: pg.records,
      schemas: [...pg.schemas],
    },
  ];
  const cache = {
    kind: "Cache",
    name: "cache-main",
    engine: "Valkey",
    region: "us-west1",
    size: 4,
    used: 2,
    clients: {},
    status: "Ready",
    restarts: 0,
  };
  const store = bucket("signing-files", "us-west1", "US");
  const sockets = {
    kind: "Sockets",
    name: "realtime",
    region: "us-west1",
    status: "Ready",
    capacity: 100,
    distribution: "Even",
    apps: [{ ...socketApp("main", []), connections: 12, messages: 88 }],
    clients: {},
  };
  for (const target of [mysql, cache, store, sockets]) {
    const id = ctx.scope.project === "notarydash" ? "nd-dev" : "ac-dev";
    target.clients[id] = {
      version: 1,
      access: "Read and write",
      identity: "runtime-" + id,
      app: "main",
    };
  }
  return { databases: [mysql, pg], buckets: [store], cache, sockets };
}
export const items = (d) => [...d.databases, ...d.buckets, d.cache, d.sockets];
export function unique(d, name) {
  ensure(slug(name), "Choose a unique lower-case name with 3–40 characters.");
  ensure(
    !items(d).some((x) => x.name === name),
    "Resource already exists in this project.",
    409,
  );
}
export function selected(list, name) {
  const r = list.find((x) => x.name === name);
  ensure(
    r,
    "The exact resource is unavailable. Select it again from inventory.",
    409,
  );
  return r;
}
export const permitted = (ctx, r) =>
  ctx.scopes.filter((s) => Object.hasOwn(r.clients, s.id));
export const options = (list) =>
  list.map((x) => option(x.name, x.name + " · " + x.region));
export const origins = (input, star = false) => {
  if (!input) return [];
  const values = input.split(",").map((v) => v.trim());
  ensure(
    values.every((v) => {
      if (v === "*") return star;
      try {
        const u = new URL(v);
        return u.protocol === "https:" && u.origin === v;
      } catch {
        return false;
      }
    }),
    "Enter HTTPS origins only, without paths or credentials.",
  );
  return [...new Set(values)];
};
export const generated = (ctx, r) =>
  permitted(ctx, r).map((s) => "https://" + s.id + ".example.test");
export const readied = (r) =>
  ensure(
    r.status === "Ready",
    "Select a running resource with no operation in progress.",
    409,
  );
