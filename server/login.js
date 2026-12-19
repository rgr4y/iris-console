import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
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
export function session(req, port) {
  const key = cookieValue(req, cookieName(req, "iris" + port));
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
    verifier,
    nonce,
    expires: Date.now() + 600000,
  });
  setTimeout(() => pending.delete(state), 600000).unref();
  cookie(req, res, "iris_oauth", state, 600, "Lax");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = client.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email"],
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
  const id = random();
  sessions.delete(session(req, 4786).key);
  sessions.set(id, {
    origin: redirect,
    db,
    expires: Date.now() + lifetime * 1000,
  });
  setTimeout(() => sessions.delete(id), lifetime * 1000).unref();
  cookie(req, res, "iris4786", id, lifetime);
}
export function logout(req, res, port) {
  sessions.delete(session(req, port).key);
  cookie(req, res, "iris" + port, "", 0);
  return { ok: true };
}
