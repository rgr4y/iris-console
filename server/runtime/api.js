import { buildsApi } from "../build-api.js";
import {
  channelFile,
  fileStore,
  memoryStore,
  notificationsApi,
} from "../notify.js";
import { runInventory } from "../run-inventory.js";
import { createLab } from "../lab/engine.js";
import { check, people } from "../policy.js";
import { networkInterfaces } from "node:os";
import { beginOAuth, logout, session } from "../login.js";
import { iamPath } from "../iam.js";
import { localOrigin, publicOrigin } from "../origin.js";
import { createWorkspace } from "../workspace.js";

// The dev server and --ephemeral instances keep edits in memory.
let dispatch;
const sandboxes = new WeakMap();
const previews = new WeakMap();
// Fixture listeners keep channels in memory and never deliver.
const fixtureChannels = memoryStore();

export default defineEventHandler(async (event) => {
  const { req, res } = event.node;
  const runtime =
    req.iris ??
    (import.meta.dev
      ? { port: Number(req.headers.host?.split(":")[1]) }
      : null);
  try {
    check(runtime, 403, "Loopback launcher required");
    const { port, liveProbe } = runtime;
    const live = Boolean(liveProbe);
    let host = runtime.origin
      ? new URL(runtime.origin).host
      : "127.0.0.1:" + port;
    if (import.meta.dev) {
      const addresses = Object.values(networkInterfaces())
        .flat()
        .filter((item) => item?.family === "IPv4")
        .map((item) => item.address);
      const authority = req.headers.host;
      check(
        ["localhost", "0.0.0.0", ...addresses].some(
          (ip) =>
            authority === ip + ":" + Number(process.env.NUXT_PORT || 4786),
        ),
        403,
        "Local address required",
      );
      host = authority;
    }
    const origin = runtime.origin || "http://" + host;
    res.setHeader("Cache-Control", "no-store");
    check(
      req.headers.host === host &&
        (!req.headers.origin || req.headers.origin === origin),
      403,
      "Local origin required",
    );
    const url = new URL(req.url, origin);
    check(url.origin === origin, 403);
    const path = url.pathname;
    // The one query the list reads accept: their last stored snapshot.
    const cached = url.search === "?cached=1" && req.method === "GET";
    const noSnapshot = () => {
      setResponseStatus(event, 204);
      return null;
    };
    const actor = req.headers["x-iris-demo-actor"];
    const preview = req.headers["x-iris-preview"];
    const labRoute = path === "/api/lab" || path.startsWith("/api/lab/");
    if (preview !== undefined) {
      check(
        preview === "isolated" &&
          !live &&
          !labRoute &&
          path !== "/healthz" &&
          !path.startsWith("/api/google/") &&
          req.headers["x-iris-sandbox"] === undefined &&
          req.headers["x-iris-login"] === undefined &&
          req.headers["x-iris-iam"] === undefined,
        403,
        "Choose the isolated QA console without other modes.",
      );
    }
    if (req.method === "GET" && path === "/healthz")
      return {
        ok: true,
        mode: "fixtures",
        iamMode: live ? "google" : "fixture",
        project: "notarydash",
        region: "us-west1",
      };
    const signed = [localOrigin, publicOrigin].includes(origin)
      ? session(req, port).current
      : undefined;
    const valid = Boolean(signed && signed.expires > Date.now());
    const requiresLogin = !live && !runtime.ephemeral;
    if (req.method === "GET" && path === "/api/google/status")
      return { signedIn: valid, requiresLogin };
    if (req.method === "GET" && path === "/api/google/login") {
      check(
        (origin === localOrigin || origin === publicOrigin) && requiresLogin,
        403,
        "Use http://localhost:4786 for Google sign-in.",
      );
      return await beginOAuth(req, res);
    }
    if (req.method === "POST" && path === "/api/google/logout") {
      check(
        [localOrigin, publicOrigin].includes(origin) &&
          req.headers.origin === origin &&
          req.headers["x-iris-login"] === "explicit",
        403,
      );
      return logout(req, res, port);
    }
    check(
      (!requiresLogin && preview === undefined) || valid,
      401,
      "Sign in to Iris.",
    );
    if (preview !== undefined)
      check(
        ["admin", "alex", "sam", "lee"].includes(actor),
        403,
        "Select a QA fixture identity.",
      );
    if (path === "/api/cloud-run") {
      check(req.method === "GET", 405);
      check(
        requiresLogin &&
          valid &&
          actor === "google" &&
          preview === undefined &&
          req.headers["x-iris-sandbox"] === undefined &&
          (!url.search || cached),
        403,
        "Signed Google session required",
      );
      const result = await runInventory(
        signed.db.users[0].email,
        undefined,
        undefined,
        undefined,
        { cached },
      );
      check(
        signed.expires > Date.now() && session(req, port).current === signed,
        401,
        "Session expired",
      );
      return result ?? noSnapshot();
    }
    let body = {};
    if (req.method !== "GET") {
      check(["PATCH", "POST"].includes(req.method), 405);
      check(req.headers["content-type"] === "application/json", 415);
      let data = "";
      let bytes = 0;
      req.setEncoding("utf8");
      for await (const chunk of req) {
        bytes += Buffer.byteLength(chunk);
        check(bytes < 32768, 413, "Request body too large");
        data += chunk;
      }
      body = JSON.parse(data);
      check(body && typeof body === "object" && !Array.isArray(body));
    }
    if (path === "/api/notifications" || path.startsWith("/api/notifications/")) {
      const action = path.slice("/api/notifications".length).replace(/^\//, "");
      const probe = req.method === "GET" && action === "";
      // A plain GET answers { allowed: false } instead of 403, so the Settings
      // card can hide itself without a failed request in the browser console.
      const deny = (ok, message) => {
        if (!ok && probe) throw Object.assign(new Error(message), { hide: true });
        check(ok, 403, message);
      };
      try {
        deny(
          !url.search && preview === undefined && !live &&
            req.headers["x-iris-sandbox"] === undefined,
          "Not available here",
        );
        if (runtime.ephemeral) {
          deny(actor === "admin", "Only the fixture admin manages channels");
          return {
            allowed: true,
            ...(await notificationsApi({
              store: fixtureChannels,
              method: req.method,
              action,
              body,
              actor,
              dryRun: true,
            })),
          };
        }
        const current =
          valid && signed.expires > Date.now() && session(req, port).current === signed;
        const email = current && signed.db.users[0].email;
        deny(
          Boolean(req.iris && requiresLogin && current && actor === "google"),
          "Signed account required",
        );
        deny(
          (process.env.IRIS_NOTIFY_ADMINS || "")
            .split(",")
            .map((item) => item.trim().toLowerCase())
            .includes(String(email).toLowerCase()),
          "Not a notification admin",
        );
        if (req.method !== "GET")
          check(req.headers.origin === origin, 403, "Same-origin request required");
        return {
          allowed: true,
          ...(await notificationsApi({
            store: fileStore(channelFile()),
            method: req.method,
            action,
            body,
            actor: email,
          })),
        };
      } catch (error) {
        if (error.hide) return { allowed: false };
        throw error;
      }
    }
    if (path === "/api/builds" || path.startsWith("/api/builds/")) {
      const action =
        path === "/api/builds" ? "list" : path.slice("/api/builds/".length);
      const read = path === "/api/builds";
      check(
        read
          ? req.method === "GET"
          : req.method === "POST" && ["review", "execute"].includes(action),
        405,
      );
      const current = () =>
        valid &&
        signed.expires > Date.now() &&
        session(req, port).current === signed;
      check(
        req.iris &&
          requiresLogin &&
          !live &&
          !runtime.ephemeral &&
          current() &&
          preview === undefined &&
          actor === "google" &&
          (!url.search || (read && cached)) &&
          req.headers["x-iris-sandbox"] === undefined,
        403,
        "Signed account required",
      );
      if (!read)
        check(
          origin === publicOrigin &&
            req.headers.origin === origin &&
            req.headers["x-iris-build"] === "explicit",
          403,
          "Confirm on the public Iris site.",
        );
      return (
        (await buildsApi({ signed, current, action, body, cached })) ??
        noSnapshot()
      );
    }
    if (path === "/api/live-jobs" || path.startsWith("/api/live-jobs/")) {
      if (
        process.env.IRIS_LIVE_JOBS !== "1" &&
        path === "/api/live-jobs" &&
        req.method === "GET"
      )
        return { enabled: false, jobs: [], history: [] };
      check(process.env.IRIS_LIVE_JOBS === "1", 404, "Live jobs disabled");
      check(
        req.iris &&
          !runtime.ephemeral &&
          !live &&
          requiresLogin &&
          valid &&
          signed.expires > Date.now() &&
          session(req, port).current === signed &&
          (!url.search || (cached && path === "/api/live-jobs")) &&
          preview === undefined &&
          actor === undefined &&
          ["x-iris-sandbox", "x-iris-iam", "x-iris-login"].every(
            (key) => req.headers[key] === undefined,
          ),
        403,
        "Signed Google session required",
      );
      check(
        req.method === "GET" ||
          (req.method === "POST" &&
            req.headers.origin === origin &&
            req.headers["x-iris-job-action"] === "explicit"),
        403,
        "Explicit same-origin action required",
      );
      const { handleLiveJobs } = await import("../jobs-live.js");
      return (
        (await handleLiveJobs({
          path,
          method: req.method,
          body,
          signed,
          cached,
          isCurrentSession: () => session(req, port).current === signed,
        })) ?? noSnapshot()
      );
    }
    // Live change requests: signed Google sessions only. Sandbox and QA keep the fixture flow.
    if (
      (path === "/api/secret-requests" || path.startsWith("/api/secret-requests/")) &&
      valid &&
      actor === "google" &&
      preview === undefined &&
      req.headers["x-iris-sandbox"] === undefined
    ) {
      const { handleLiveRequests, liveRequestsEnabled } = await import(
        "../secret-requests-live.js"
      );
      if (!liveRequestsEnabled() && req.method === "GET" && path === "/api/secret-requests")
        return { live: true, enabled: false, requests: [], secrets: [], targets: [] };
      check(
        req.iris && requiresLogin && !live && !runtime.ephemeral && !url.search,
        403,
        "Signed Google session required",
      );
      if (req.method !== "GET")
        check(req.headers.origin === origin, 403, "Same-origin request required");
      return await handleLiveRequests({
        path,
        method: req.method,
        body,
        email: signed.db.users[0].email,
        current: () =>
          signed.expires > Date.now() && session(req, port).current === signed,
      });
    }
    if (preview !== undefined) {
      check(
        signed.expires > Date.now() && session(req, port).current === signed,
        401,
        "Session expired. Sign in again.",
      );
      let qa = previews.get(signed);
      if (!qa) {
        qa = createWorkspace({ isolatedSecrets: true });
        previews.set(signed, qa);
      }
      const result = qa(req.method, url, body, actor, req.headers["if-match"]);
      return req.method === "GET" && path === "/api/session"
        ? {
            ...result,
            preview: true,
            account: signed.account,
            expires: signed.expires,
          }
        : result;
    }
    if (actor === "google")
      check(
        signed && signed.expires > Date.now(),
        401,
        "Session expired. Sign in again.",
      );
    if (labRoute) {
      check(
        req.headers["x-iris-sandbox"] === "isolated" && !live,
        403,
        "Choose the isolated sandbox first.",
      );
      const owner = valid
        ? signed
        : runtime.ephemeral && people.find((person) => person.id === actor);
      check(
        owner && (!valid || actor === "google"),
        403,
        "Use your current identity to enter the sandbox.",
      );
      let lab = sandboxes.get(owner);
      if (!lab) {
        lab = createLab();
        sandboxes.set(owner, lab);
      }
      return lab(req.method, url, body, req.headers["if-match"]);
    }
    if (live && path === iamPath && req.method === "POST") {
      check(
        req.headers.origin === origin &&
          req.headers["x-iris-iam"] === "google" &&
          !url.search,
        403,
        "Explicit same-origin check required",
      );
      return await liveProbe(body);
    }
    dispatch ??= createWorkspace(runtime);
    return dispatch(
      req.method,
      url,
      body,
      actor,
      req.headers["if-match"],
      signed,
    );
  } catch (error) {
    const code = Number.isInteger(error.code)
      ? error.code
      : error instanceof SyntaxError
        ? 400
        : 500;
    setResponseStatus(event, code);
    return {
      error: {
        code,
        message:
          code === 500
            ? "Internal fixture error"
            : error instanceof SyntaxError
              ? "Malformed JSON"
              : error.message,
        status:
          {
            400: "INVALID_ARGUMENT",
            401: "UNAUTHENTICATED",
            403: "PERMISSION_DENIED",
            404: "NOT_FOUND",
            405: "METHOD_NOT_ALLOWED",
            413: "PAYLOAD_TOO_LARGE",
            415: "UNSUPPORTED_MEDIA_TYPE",
            409: "ABORTED",
            502: "UNAVAILABLE",
          }[code] || "UNKNOWN",
      },
    };
  }
});
