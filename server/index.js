// Keep credentials and fixture persistence out of Nuxt's public runtime config.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { listener } from "../.output/server/index.mjs";
import { externalOrigin } from "./origin.js";
import { probe } from "./iam.js";

async function readProbe() {
  if (process.stdin.isTTY)
    throw Error("Pipe a short-lived Google access token to pnpm iam");
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 16384) throw Error("Invalid token length");
  }
  return probe(input.trim());
}

const tunnel = process.argv.includes("--tunnel-origin");
if (
  tunnel &&
  (process.argv.includes("--iam-live") || process.argv.includes("--ephemeral"))
)
  throw Error("Tunnel origin requires Google login");
const liveProbe = process.argv.includes("--iam-live")
  ? await readProbe()
  : undefined;
const port = tunnel
  ? 4786
  : Number(process.env.PORT || (liveProbe ? 4785 : 4783));
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Invalid port");
const host = "127.0.0.1:" + port;
const directory =
  liveProbe || process.argv.includes("--ephemeral")
    ? undefined
    : fileURLToPath(new URL("../.local/", import.meta.url));
const runtime = Object.freeze({
  port,
  directory,
  liveProbe,
  ephemeral: process.argv.includes("--ephemeral"),
});
createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://lh3.googleusercontent.com; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  const origin = externalOrigin(req, port, tunnel);
  res.setHeader("Referrer-Policy", "no-referrer");
  if (
    !origin ||
    (req.headers.origin && req.headers.origin !== origin) ||
    !/^\/(?![\\/])/.test(req.url)
  ) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: {
          code: 403,
          message: "Local origin required",
          status: "PERMISSION_DENIED",
        },
      }),
    );
    return;
  }
  req.iris = { ...runtime, origin };
  return listener(req, res);
}).listen(port, tunnel ? "0.0.0.0" : "127.0.0.1", () =>
  console.log("Iris fixture server http://" + host),
);
