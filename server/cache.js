// Last-good page snapshots in the host's private Redis (IRIS_REDIS_SOCKET).
// The cache is optional: unset, missing or hung Redis turns every call into a
// no-op (logged once), never an error or a delay for the person loading a page.
// A hand-rolled RESP client over node:net instead of the `redis` package: Iris
// sends two commands, and one short connection per command on a local socket
// leaves no reconnect state or offline queue to go wrong when Redis restarts.
import { createConnection } from "node:net";
import { createHash } from "node:crypto";

const TTL_SECONDS = 7 * 24 * 3600;
let warned = false;
function off(reason) {
  if (!warned) console.warn("Iris snapshot cache off: " + reason);
  warned = true;
  return null;
}

// Resolves to the reply (string or null); never rejects.
export function command(
  args,
  { path = process.env.IRIS_REDIS_SOCKET, timeout = 250 } = {},
) {
  if (!path) return Promise.resolve(off("IRIS_REDIS_SOCKET is not set"));
  return new Promise((resolve) => {
    let reply = Buffer.alloc(0);
    const socket = createConnection({ path });
    const finish = (value, error) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(error ? off(error.message) : value);
    };
    const timer = setTimeout(
      () => finish(null, Error("Redis did not answer")),
      timeout,
    );
    socket.on("error", (error) => finish(null, error));
    socket.on("close", () => finish(null));
    socket.on("data", (chunk) => {
      reply = Buffer.concat([reply, chunk]);
      const end = reply.indexOf("\r\n");
      if (end < 0) return;
      const head = reply.subarray(1, end).toString();
      if (reply[0] === 43 || reply[0] === 58) return finish(head); // +OK, :integer
      if (reply[0] === 45) return finish(null, Error(head)); // -ERR
      const size = Number(head);
      if (reply[0] !== 36) return finish(null, Error("Unexpected Redis reply"));
      if (size < 0) return finish(null); // $-1: no such key
      if (reply.length >= end + 2 + size + 2)
        finish(reply.subarray(end + 2, end + 2 + size).toString());
    });
    const parts = args.map(String);
    socket.write(
      "*" +
        parts.length +
        "\r\n" +
        parts
          .map((p) => "$" + Buffer.byteLength(p) + "\r\n" + p + "\r\n")
          .join(""),
    );
  });
}

// Scoped by endpoint and by the identity the endpoint authorizes, because
// these payloads carry per-account permissions.
const key = (endpoint, email) =>
  "iris:snapshot:v1:" +
  endpoint +
  ":" +
  createHash("sha256")
    .update(String(email).toLowerCase())
    .digest("hex")
    .slice(0, 32);

export const snapshots = {
  async read(endpoint, email) {
    if (!email) return null;
    try {
      const raw = await command(["GET", key(endpoint, email)]);
      return raw ? { ...JSON.parse(raw), cached: true } : null;
    } catch {
      return null;
    }
  },
  // Fire and forget: storing never delays or fails the live response.
  save(endpoint, email, value) {
    if (email)
      command([
        "SET",
        key(endpoint, email),
        JSON.stringify(value),
        "EX",
        TTL_SECONDS,
      ]);
    return value;
  },
};
