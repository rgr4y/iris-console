import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, openSync, closeSync } from "node:fs";
import { initial as newWorkspace } from "./workspace.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";

import { localOrigin, publicOrigin } from "./origin.js";
function callback(req) {
  return req.iris?.origin === publicOrigin ? publicOrigin : localOrigin;
}
function cookieName(req, key) {
  return callback(req) === publicOrigin ? "__Host-" + key : key;
}
const sessions = new Map();
const pending = new Map();
const lifetime = 900;
const random = () => randomBytes(32).toString("base64url");
const cookieValue = (req, name) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(name + "="))
    ?.slice(name.length + 1);
const cookie = (req, res, name, value, ttl, sameSite = "Strict") =>
  res.appendHeader(
    "Set-Cookie",
    `${cookieName(req, name)}=${value};${callback(req) === publicOrigin ? " Secure;" : ""} HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${ttl}`,
  );
function store(key, work) {
  const dir = join(homedir(), ".config", "iris-console", "sessions");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "web.sqlite");
  closeSync(openSync(file, "a", 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS remembered (hash TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, expires INTEGER NOT NULL)",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS profile_photos (hash TEXT PRIMARY KEY REFERENCES remembered(hash) ON DELETE CASCADE, picture TEXT NOT NULL)",
    );
    return work(db, createHash("sha256").update(key).digest("hex"));
  } finally {
    db.close();
  }
}
function profilePhoto(value) {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (
      url.origin === "https://lh3.googleusercontent.com" &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    return;
  }
}
function cache(key, origin, identity, expires, initial) {
  const db = initial();
  db.users = [
    {
      id: "google",
      name: identity.name || identity.email.split("@")[0],
      email: identity.email,
      base: [],
      sets: [],
      grants: [],
      denies: [],
    },
  ];
  db.resources = [];

  sessions.set(key, {
    origin,
    db,
    expires,
    authenticatedAt:
      expires - (key.startsWith("r_") ? 7 * 86400 : lifetime) * 1000,
    account: {
      name: db.users[0].name,
      email: identity.email,
      picture: profilePhoto(identity.picture),
    },
  });
  setTimeout(
    () => sessions.delete(key),
    Math.max(1, expires - Date.now()),
  ).unref();
}
function remembered(req, port, key) {
  return (
    port === 4786 &&
    callback(req) === publicOrigin &&
    /^r_[A-Za-z0-9_-]{43}$/.test(key ?? "")
  );
}
function revoke(
  req,
  port,
  key = cookieValue(req, cookieName(req, "iris" + port)),
) {
  if (remembered(req, port, key))
    store(key, (db, hash) =>
      db.prepare("DELETE FROM remembered WHERE hash=?").run(hash),
    );
  if (sessions.get(key)?.origin === callback(req)) sessions.delete(key);
}
export function session(req, port) {
  const key = cookieValue(req, cookieName(req, "iris" + port));
  if (remembered(req, port, key)) {
    const row = store(key, (db, hash) =>
      db
        .prepare(
          "SELECT email,name,expires,picture FROM remembered LEFT JOIN profile_photos USING(hash) WHERE hash=? AND expires>?",
        )
        .get(hash, Date.now()),
    );
    if (!row || process.env.IRIS_LIVE_JOBS === "1")
      return { key: undefined, current: undefined };
    if (!sessions.has(key))
      cache(key, publicOrigin, row, row.expires, newWorkspace);
  }
  const value = sessions.get(key);
  return value?.origin === callback(req)
    ? { key, current: value }
    : { key: undefined, current: undefined };
}
export async function oauthConfig(read = readFile, redirect = localOrigin) {
  const data = JSON.parse(
    await read(join(homedir(), ".config/iris-console/oauth.json"), "utf8"),
  );
  const web = data.web;
  if (
    !web?.client_id ||
    !web?.client_secret ||
    !web.redirect_uris?.includes(redirect)
  )
    throw Error("Invalid OAuth configuration");
  return web;
}
export async function beginOAuth(req, res, deps = {}) {
  const redirect = callback(req);
  if (pending.size >= 512) throw Error("Too many pending authorizations");
  const config = deps.config
    ? await deps.config()
    : await oauthConfig(readFile, redirect);
  const client =
    deps.client ||
    new OAuth2Client(config.client_id, config.client_secret, redirect);
  const state = random(),
    verifier = random(),
    nonce = random();
  pending.set(state, {
    origin: redirect,
    // The cross-site callback may omit the previous Strict cookie.
    previous: cookieValue(req, cookieName(req, "iris4786")),
    remember:
      redirect === publicOrigin &&
      process.env.IRIS_LIVE_JOBS !== "1" &&
      new URL(req.url, redirect).searchParams.get("remember") === "1",
    verifier,
    nonce,
    expires: Date.now() + 600000,
  });
  setTimeout(() => pending.delete(state), 600000).unref();
  cookie(req, res, "iris_oauth", state, 600, "Lax");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = client.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email", "profile"],
    include_granted_scopes: false,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  res.writeHead(302, { Location: url });
  res.end();
}
export async function finishOAuth(req, res, initial, deps = {}) {
  const redirect = callback(req);
  const url = new URL(req.url, redirect);
  const state = url.searchParams.get("state"),
    browser = cookieValue(req, cookieName(req, "iris_oauth"));
  const attempt = pending.get(state);
  pending.delete(state);
  cookie(req, res, "iris_oauth", "", 0, "Lax");
  if (
    url.searchParams.has("error") ||
    !state ||
    !browser ||
    state.length !== browser.length ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(browser)) ||
    !attempt ||
    attempt.origin !== redirect ||
    attempt.expires < Date.now() ||
    !url.searchParams.get("code")
  )
    throw Error("Invalid OAuth response");
  const config = deps.config
    ? await deps.config()
    : await oauthConfig(readFile, redirect);
  const client =
    deps.client ||
    new OAuth2Client(config.client_id, config.client_secret, redirect);
  const { tokens } = await client.getToken({
    code: url.searchParams.get("code"),
    codeVerifier: attempt.verifier,
    redirect_uri: redirect,
  });
  if (!tokens?.id_token) throw Error("Invalid identity");
  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: config.client_id,
  });
  const identity = ticket.getPayload();
  if (
    !identity ||
    identity.nonce !== attempt.nonce ||
    !identity.email ||
    identity.email_verified !== true
  )
    throw Error("Invalid identity");
  // Authentication is independent from provider authorization. Cloud Run
  // testIamPermissions requires cloud-platform, which this client never requests.
  const ttl = attempt.remember ? 7 * 86400 : lifetime;
  const id = (attempt.remember ? "r_" : "") + random();
  const expires = Date.now() + ttl * 1000;
  if (attempt.previous) revoke(req, 4786, attempt.previous);
  revoke(req, 4786);
  if (attempt.remember) {
    store(id, (db, hash) => {
      db.prepare("DELETE FROM remembered WHERE expires <= ?").run(Date.now());
      const picture = profilePhoto(identity.picture);
      db.prepare("INSERT INTO remembered VALUES (?, ?, ?, ?)").run(
        hash,
        identity.email,
        identity.name || "",
        expires,
      );
      if (picture)
        db.prepare("INSERT INTO profile_photos VALUES (?, ?)").run(
          hash,
          picture,
        );
    });
  }
  cache(id, redirect, identity, expires, initial);
  cookie(req, res, "iris4786", id, ttl);
}
export function logout(req, res, port) {
  revoke(req, port);
  cookie(req, res, "iris" + port, "", 0);
  return { ok: true };
}
