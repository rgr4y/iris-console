// Read-only fixture representations. Paths and collection keys follow Google REST APIs.
// https://cloud.google.com/compute/docs/reference/rest/v1
// https://cloud.google.com/memorystore/docs/valkey/reference/rest
// https://cloud.google.com/sql/docs/mysql/admin-api/rest/v1/instances/list
// https://cloud.google.com/artifact-registry/docs/reference/rest/v1/projects.locations.repositories/list
// https://cloud.google.com/secret-manager/docs/reference/rest/v1/projects.secrets/list
// https://cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.triggers/list
// https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/list
export function inventory(resources) {
  const project = "notarydash";
  const location = "us-west1";
  const parent = `projects/${project}/locations/${location}`;
  const select = (kind) =>
    resources.filter((resource) => resource.kind === kind);
  const named = (kind, prefix) =>
    select(kind).map((resource) => ({ name: prefix + resource.id }));
  return {
    [`/v1/projects/${project}/instances`]: {
      items: select("Database").map((resource) => ({
        name: resource.id,
        project,
        region: location,
        databaseVersion: "MYSQL_8_4",
      })),
    },
    [`/v1/${parent}/instances`]: {
      instances: named("Cache", `${parent}/instances/`),
    },
    [`/v1/${parent}/repositories`]: {
      repositories: named("Registry", `${parent}/repositories/`),
    },
    [`/v1/projects/${project}/secrets`]: {
      secrets: named("Secret", `projects/${project}/secrets/`),
    },
    [`/v1/${parent}/triggers`]: {
      triggers: select("Build").map((resource) => ({ name: resource.id })),
    },
    [`/compute/v1/projects/${project}/global/networks`]: {
      items: select("Network").map((resource) => ({ name: resource.id })),
    },
    [`/compute/v1/projects/${project}/regions/${location}/subnetworks`]: {
      items: select("Subnet").map((resource) => ({ name: resource.id })),
    },
    [`/compute/v1/projects/${project}/zones/us-west1-c/instances`]: {
      items: select("VM").map((resource) => ({ name: resource.id })),
    },
    [`/compute/v1/projects/${project}/regions/${location}/urlMaps`]: {
      items: select("Load balancer").map((resource) => ({ name: resource.id })),
    },
    [`/v2/${parent}/jobs`]: {
      jobs: named("Job", `${parent}/jobs/`),
    },
    [`/v1/${parent}/serviceConnectionPolicies`]: {
      serviceConnectionPolicies: named(
        "Network policy",
        `${parent}/serviceConnectionPolicies/`,
      ),
    },
  };
}
