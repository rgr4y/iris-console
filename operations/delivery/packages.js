import { ensure } from "../../server/lab/kit.js";

export function artifactPackage(
  release,
  message = "Artifact package metadata is unavailable. Build a new image from source.",
) {
  const packageName =
    release.artifactPackage ??
    (release.artifactPromotion === false
      ? release.config?.packages
      : undefined);
  ensure(
    ["none", "image-tools", "database-client"].includes(packageName),
    message,
    409,
  );
  return packageName;
}

export function packageIssue(delivery, packageName) {
  return packageName &&
    packageName !== "none" &&
    delivery.packageEligible === false
    ? `Package ${packageName} is not eligible for this plan and runtime.`
    : "";
}
