import { slug } from "../../server/lab/kit.js";

const notaryDashManifests = [
  {
    repo: "notarydash/signing",
    name: "Signing room",
    root: "",
    manifest: "composer.json",
    runtime: "PHP 8.4",
    mode: "Process",
    outputs: ["", "dist", "public", "build"],
  },
  {
    repo: "notarydash/portal",
    name: "Customer portal",
    root: "apps/web",
    manifest: "package.json",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
    outputs: ["", "dist", "public", "build"],
  },
  {
    repo: "notarydash/portal",
    name: "Admin portal",
    root: "apps/admin",
    manifest: "package.json",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
    outputs: ["", "dist", "public", "build"],
  },
  {
    repo: "examples/plain-html",
    name: "Welcome site",
    root: "",
    manifest: "index.html",
    runtime: "HTML",
    mode: "Static",
    output: "",
    outputs: [""],
  },
  {
    repo: "examples/statamic",
    name: "Statamic site",
    root: "",
    manifest: "composer.json",
    runtime: "PHP 8.4",
    mode: "Process",
    framework: "Statamic",
  },
];
const acmeManifests = [
  {
    repo: "acme-labs/portal",
    name: "Acme customer site",
    root: "",
    manifest: "package.json",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
    outputs: ["", "dist", "public", "build"],
  },
];

export function manifestsFor(project) {
  if (project === "notarydash") return notaryDashManifests;
  if (project === "acme-labs") return acmeManifests;
  return [];
}

const coreRepository = (project, repository) =>
  project === "notarydash" && repository === "notarydash/web";

export function hasFixtureRepository(project, repository) {
  return (
    coreRepository(project, repository) ||
    manifestsFor(project).some((entry) => entry.repo === repository)
  );
}

export const missingStaticOutput = "The output directory was not produced.";
const syntheticOutputs = ["", "dist", "public", "build"];

export const sourceDirectory = (path) => (path === "." ? "" : (path ?? ""));

const directory = (path) =>
  path === "" ||
  (typeof path === "string" &&
    path
      .split("/")
      .every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)));

export function buildSourceError(project, source, config) {
  const repository = source?.repository;
  const root = sourceDirectory(config?.root ?? source?.root);
  const output = sourceDirectory(config?.output ?? source?.output);
  const isStatic = source?.mode === "Static";

  if (!directory(root) || !directory(output))
    return "Use a relative directory inside the repository.";

  // Original stages and the built-in replica sources use simulated build settings.
  const synthetic =
    !repository ||
    repository === "Unlinked" ||
    (coreRepository(project, repository) &&
      (source.runtime === undefined || source.runtime === "PHP 8.4")) ||
    (project === "acme-labs" &&
      repository === "acme-labs/portal" &&
      source.runtime === "PHP 8.4" &&
      source.output === undefined);
  if (synthetic)
    return isStatic && !syntheticOutputs.includes(output)
      ? missingStaticOutput
      : "";

  const components = manifestsFor(project).filter(
    (entry) => entry.repo === repository,
  );
  const template =
    !hasFixtureRepository(project, repository) &&
    ["Laravel", "Nuxt", "Static HTML"].includes(source.runtime) &&
    repository.startsWith(project + "/") &&
    slug(repository.slice(project.length + 1));

  if (template) {
    if (root) return "Application root is missing from this repository.";
    return isStatic && output !== "" ? missingStaticOutput : "";
  }
  if (!components.length)
    return "Repository is outside this project's authorized inventory.";
  const component = components.find((entry) => entry.root === root);
  if (!component) return "Application root is missing from this repository.";
  if (component.runtime !== source.runtime)
    return "Choose the build runtime supported by the selected component.";
  if (component.runtime === "HTML" && !isStatic)
    return "HTML requires static serving.";
  if (component.framework && source.mode !== component.mode)
    return "Statamic requires process serving.";
  if (isStatic && !component.outputs?.includes(output))
    return missingStaticOutput;
  return "";
}
