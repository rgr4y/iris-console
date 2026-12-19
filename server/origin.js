// The OAuth web client has exactly two registered redirects. Never derive them
// from an arbitrary Host or X-Forwarded-Host header.
export const localOrigin = "http://localhost:4786";
export const publicOrigin = "https://iris.notarydash.com";
export function externalOrigin(req, port, tunnel) {
  const host = req.headers.host;
  const local = "http://127.0.0.1:" + port;
  if (!tunnel) return host === "127.0.0.1:" + port ? local : null;
  if (host === "iris.notarydash.com") {
    const peer = req.socket.remoteAddress;
    return (peer === "127.0.0.1" ||
      peer === "::1" ||
      peer === "::ffff:127.0.0.1") &&
      req.headers["x-forwarded-proto"] === "https"
      ? publicOrigin
      : null;
  }
  if (
    req.headers["cf-ray"] ||
    req.headers["x-forwarded-host"] ||
    req.headers["x-forwarded-proto"]
  )
    return null;
  if (host === "localhost:4786") return localOrigin;
  if (req.socket.localAddress && host === req.socket.localAddress + ":4786")
    return "http://" + host;
  return host === "127.0.0.1:4786" ? local : null;
}
