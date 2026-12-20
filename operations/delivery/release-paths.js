export const previousDirectory = "/var/www/html";
export const currentDirectory = "/workspace";

export const legacyPaths = {
  cache: previousDirectory + "/storage/cache.php",
  uploads: previousDirectory + "/storage/uploads",
};
export const refreshedCache = currentDirectory + "/storage/cache.php";

function knownDirectory(path) {
  return [previousDirectory, currentDirectory].includes(path)
    ? path
    : undefined;
}

export function captureReleasePaths(path, stores, previousPath) {
  return {
    path: knownDirectory(path),
    previousPath: knownDirectory(previousPath),
    storedPaths: {
      cache: [legacyPaths.cache, refreshedCache].includes(stores.cache)
        ? stores.cache
        : undefined,
      uploads:
        stores.uploads === legacyPaths.uploads ? stores.uploads : undefined,
    },
  };
}

export function cacheOutcome({ path, storedPaths }) {
  if (storedPaths.cache === refreshedCache)
    return path === currentDirectory
      ? "Resolved refreshed cache path"
      : "This image cannot resolve the refreshed cache path";
  if (storedPaths.cache === legacyPaths.cache)
    return path === currentDirectory
      ? "Resolved through the compatibility symlink"
      : "Resolved in the image working directory";
  return "Evidence unavailable";
}

export function inspectReleasePaths(release) {
  if (release.status !== "Deployed" || !release.storedPaths)
    return { "Working directory": "Evidence unavailable" };

  const paths = captureReleasePaths(
    release.path,
    release.storedPaths,
    release.previousPath,
  );
  const { path, storedPaths, previousPath } = paths;
  if (!path) return { "Working directory": "Evidence unavailable" };

  const compatible = path === currentDirectory;
  return {
    "Working directory": path,
    Compatibility: compatible
      ? previousDirectory + " → " + currentDirectory + " symlink"
      : "Legacy directory exists directly",
    "Redacted trace comparison": previousPath
      ? previousPath + "/[redacted] → " + path + "/[redacted]"
      : "Previous release evidence unavailable",
    "Stored cache path": storedPaths.cache ?? "Evidence unavailable",
    "Cache outcome": cacheOutcome(paths),
    "Stored uploads path": storedPaths.uploads ?? "Evidence unavailable",
    "Uploads outcome": storedPaths.uploads
      ? compatible
        ? "Unchanged; resolved through the compatibility symlink"
        : "Unchanged; resolved in the image working directory"
      : "Evidence unavailable",
  };
}
