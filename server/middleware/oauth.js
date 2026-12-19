import { localOrigin, publicOrigin } from "../origin.js";
import { finishOAuth } from "../login.js";
import { initial } from "../workspace.js";

export default defineEventHandler(async (event) => {
  const { req, res } = event.node;
  const url = new URL(req.url, "http://localhost:4786");
  if (
    req.method !== "GET" ||
    url.pathname !== "/" ||
    (!url.searchParams.has("code") && !url.searchParams.has("error"))
  )
    return;
  if (
    ![localOrigin, publicOrigin].includes(req.iris?.origin) &&
    !(import.meta.dev && req.headers.host === "localhost:4786")
  )
    return;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    await finishOAuth(req, res, initial);
    res.writeHead(302, { Location: "/" });
  } catch {
    res.writeHead(302, { Location: "/?auth=error" });
  }
  res.end();
});
