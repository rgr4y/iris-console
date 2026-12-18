import { web } from "./google.js";
import { check } from "./policy.js";
export const iamPath = web + ":testIamPermissions";
export const endpoint = "https://run.googleapis.com" + iamPath;
export const mapping = Object.freeze({
  "run.services.get": "compute.read",
  "run.services.update": "compute.scale",
  "run.revisions.list": "releases.read",
});
export function probe(token, send = fetch) {
  if (typeof token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
    throw Error("Supply one Google OAuth access token on stdin.");
  return async (body) => {
    const permissions = body.permissions;
    check(
      Object.keys(body).length === 1 &&
        Array.isArray(permissions) &&
        permissions.length > 0 &&
        permissions.length <= 3 &&
        new Set(permissions).size === permissions.length &&
        permissions.every(
          (key) => typeof key === "string" && Object.hasOwn(mapping, key),
        ),
      400,
      "Unsupported IAM check",
    );
    try {
      const response = await send(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ permissions }),
      });
      if (!response.ok) {
        if (response.status === 401)
          check(
            false,
            401,
            "Google rejected the credential. Restart with a fresh token.",
          );
        if (response.status === 403)
          check(
            false,
            403,
            "Google refused this check. Verify access, API enablement and quota configuration.",
          );
        throw Error();
      }
      const data = await response.json();
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        Object.keys(data).some((key) => key !== "permissions")
      )
        throw Error();
      const granted = Object.hasOwn(data, "permissions")
        ? data.permissions
        : [];
      if (
        !Array.isArray(granted) ||
        !granted.every((key) => permissions.includes(key))
      )
        throw Error();
      return { permissions: granted };
    } catch (error) {
      if (error.code === 401 || error.code === 403) throw error;
      check(
        false,
        502,
        "IAM check failed. No simulated result was substituted.",
      );
    }
  };
}
