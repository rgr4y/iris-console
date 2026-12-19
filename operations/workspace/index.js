import { randomUUID } from "node:crypto";
import { environment } from "../../server/lab/sample.js";
import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  option,
  readers,
  result,
  row,
  section,
  select,
  slug,
  text,
  toggle,
} from "../../server/lab/kit.js";

const safeName = (name) =>
  ensure(
    /^[a-zA-Z][a-zA-Z0-9 -]{1,41}[a-zA-Z0-9]$/.test(name),
    "Use 3–43 letters, numbers, spaces or dashes.",
  );
const directory = (path) =>
  ensure(
    !path ||
      path.split("/").every((p) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p)),
    "Use a relative directory inside the repository.",
  );
const sourceFields = (repositories, component) => [
  select(
    "repo",
    "Repository",
    [...repositories, "Restricted", "Disconnected", "No repositories"],
    component?.repo,
  ),
  select("branch", "Branch", ["main", "staging", "release"]),
  text("name", "Application name", component?.name ?? "New application"),
  select("region", "Region", ["us-west1", "us-east1"]),
  select(
    "runtime",
    "Build runtime",
    ["PHP 8.4", "Node 22", "HTML"],
    component?.runtime,
  ),
  text("root", "Application root", component?.root ?? "", {
    optional: true,
    description:
      "Leave blank for repository root, or select a detected component.",
  }),
  select("mode", "Serving mode", ["Process", "Static"], component?.mode),
  text("output", "Static output", component?.output ?? "dist", {
    when: { key: "mode", value: "Static" },
    optional: true,
    description: "Relative to the application root. Empty serves the root.",
  }),
];
const planFields = [
  select("mode", "Start from", ["Replicate", "Blank"]),
  text("name", "Environment name", "preview-blue"),
  select("branch", "Branch", ["staging", "main", "release"]),
  select("color", "Environment color", ["Violet", "Teal", "Amber"]),
  select("compute", "Compute", ["Scale to zero", "Current capacity"]),
  select("database", "Database", [
    "New · scale to zero",
    "New",
    "Shared",
    "None",
  ]),
  select("cache", "Cache", [
    "New · scale to zero",
    "Shared",
    "Shared with prefix",
    "None",
  ]),
  select("sockets", "WebSockets", ["None", "New small cluster", "Shared"]),
  select("storage", "Object storage", ["None", "New empty bucket"]),
  select("email", "Email", ["Disabled", "Sandbox sink"]),
  toggle("reuse", "Approve shared dependencies", false, {
    description:
      "A cache prefix changes key names only. Credentials and notification targets are never copied.",
  }),
];
function plan(v) {
  const shared = ["database", "cache", "sockets"].filter((k) =>
    v[k].startsWith("Shared"),
  );
  ensure(
    !shared.length || v.reuse,
    "Confirm every shared dependency before proceeding.",
  );
  ensure(
    v.mode !== "Blank" || shared.length === 0,
    "Blank environments must be isolated.",
  );
  const cost =
    (v.compute === "Scale to zero" ? 0 : 23) +
    (v.database === "New" ? 28 : 0) +
    (v.sockets === "New small cluster" ? 12 : 0);
  return { shared, cost };
}
const contextLink = (scope) => go("Open environment", "applications", scope.id);
const notaryDashManifests = [
  {
    repo: "notarydash/signing",
    name: "Signing room",
    root: "",
    manifest: "composer.json",
    runtime: "PHP 8.4",
    mode: "Process",
  },
  {
    repo: "notarydash/portal",
    name: "Customer portal",
    root: "apps/web",
    manifest: "package.json",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
  },
  {
    repo: "notarydash/portal",
    name: "Admin portal",
    root: "apps/admin",
    manifest: "package.json",
    runtime: "Node 22",
    mode: "Static",
    output: "dist",
  },
  {
    repo: "examples/plain-html",
    name: "Welcome site",
    root: "",
    manifest: "index.html",
    runtime: "HTML",
    mode: "Static",
    output: "",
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
  },
];
export function views(ctx) {
  const { scope: s, org, state, scopes } = ctx;
  const role = ctx.role;
  const root = "projects/" + s.project + "/locations/";
  const identity = (region, service) => root + region + "/services/" + service;
  const data = (org.workspace ??= { mappings: [], temporary: [] });
  const local = (state.workspace ??= {});
  const mappings = data.mappings.filter((m) => m.scope === s.id);
  const manifests =
    s.project === "notarydash"
      ? notaryDashManifests
      : s.project === "acme-labs"
        ? acmeManifests
        : [];
  const repositories = [...new Set(manifests.map((entry) => entry.repo))];
  const defaultSource = {
    repository:
      s.project === "notarydash"
        ? "notarydash/web"
        : s.project === "acme-labs"
          ? "acme-labs/portal"
          : "Unlinked",
    branch: "main",
    root: "",
    runtime: "PHP 8.4",
    mode: "Process",
  };
  const sourceInProject =
    !state.source ||
    state.source.repository === "Unlinked" ||
    repositories.includes(state.source.repository) ||
    (state.source.repository?.startsWith(s.project + "/") &&
      slug(state.source.repository.slice(s.project.length + 1)));
  const currentSource = sourceInProject
    ? (state.source ?? defaultSource)
    : { repository: "Unlinked", branch: "main", root: "", mode: "Process" };
  const services = (location) => [
    ...new Set([
      ...(s.project === "notarydash"
        ? ["notarydash-api", "notarydash-pdf", "notarydash-worker"]
        : []),
      ...scopes
        .filter(
          (scope) =>
            scope.project === s.project &&
            scope.region === location &&
            scope.resource.startsWith(identity(location, "")),
        )
        .map((scope) => scope.resource.split("/").at(-1)),
    ]),
  ];
  const regions = [
    s.region,
    ...["us-west1", "us-east1", "us-central1", "europe-west1"].filter(
      (x) => x !== s.region,
    ),
  ];
  const fields = [
    select("project", "Project", [s.project]),
    select("region", "Region", regions),
  ];
  function discover(v) {
    ensure(
      v.project === s.project &&
        regions.includes(v.region) &&
        v.region !== "us-east1",
      "Listing is denied for this project or region.",
      403,
    );
    if (v.region === "europe-west1")
      return result(
        "Discovery delayed",
        "No mapping changed. Retry after the inventory is current.",
        { status: "unknown" },
      );
    return inspect(
      "Cloud Run inventory",
      v.project + " · " + v.region + " · Fixture read only",
      {
        sections: [
          section(
            "Services",
            v.region === "us-central1"
              ? []
              : services(v.region).map((name) =>
                  row(
                    name,
                    { Service: name, Identity: identity(v.region, name) },
                    {
                      links: [
                        launch("Adopt", "adopt", { ...v, service: name }),
                      ],
                    },
                  ),
                ),
            { empty: "No services in this region." },
          ),
        ],
      },
    );
  }
  function target(v) {
    const read = discover(v);
    ensure(
      read.sections?.[0]?.rows.some((item) => item.id === v.service),
      "Service is missing or discovery has not settled.",
      409,
    );
    const id = identity(v.region, v.service);
    const existing = data.mappings.find((m) => m.identity === id);
    ensure(
      !existing || existing.scope === s.id,
      "Service belongs to a different environment. No mapping moved.",
      409,
    );
    ensure(
      existing?.status !== "Unresolved",
      "Reconcile the missing service first.",
      409,
    );
    return id;
  }
  function create(name, env, source, config = {}, region = s.region) {
    safeName(name);
    const id = s.project + "-" + randomUUID().slice(0, 8);
    const stage = environment(
      id,
      s.organization,
      s.project,
      env,
      name,
      "sandbox-" + id.slice(-8),
    );
    stage.region = region;
    stage.resource = stage.resource.replace(
      "/locations/us-west1/",
      "/locations/" + region + "/",
    );
    Object.assign(stage, {
      requests: 0,
      errors: 0,
      previews: 0,
      status: "Ready",
      revision: "Not deployed",
      deployed: "",
    });
    const workspace = {
      disposable: true,
      plan: config,
      owner: role,
      from: s.id,
    };
    ctx.createStage(stage, {
      workspace,
      source,
      traffic: {},
      latestReady: "Not deployed",
      latestBuilt: "Not built",
    });
    data.temporary.push(id);
    return result(
      "Environment created",
      stage.app +
        " · " +
        stage.environment +
        " is ready for a first deployment.",
      {
        facts: {
          Identity: stage.resource,
          Owner: role,
          Repository: source.repository,
          Branch: source.branch,
        },
        links: [contextLink(stage)],
      },
    );
  }
  const openSlots = scopes.filter(
    (x) => data.temporary.includes(x.id) && x.id !== s.id,
  );
  function retirement(v) {
    const target = openSlots.find((x) => x.id === v.target);
    ensure(target, "Choose a disposable environment.", 409);
    ensure(target.appId, "Application identity is unavailable.", 409);
    const stages =
      v.mode === "Environment"
        ? [target]
        : scopes.filter((x) => x.appId === target.appId);
    ensure(
      stages.every(
        (x) =>
          openSlots.includes(x) &&
          !data.mappings.some((m) => m.scope === x.id) &&
          (x.status === "Stopped" ||
            (x.status === "Ready" && !x.deployed && !x.requests)),
      ),
      "Stop any serving environment and remove service mappings before retiring disposable stages. Current and original stages are protected.",
      409,
    );
    return { target, stages };
  }
  const stagePlan = (v) => {
    ensure(
      v.mode !== "Replicate" || sourceInProject,
      "The saved repository is outside this project. Create a blank stage instead.",
      403,
    );
    return plan(v);
  };
  const repoCheck = (v) => {
    ensure(
      v.repo !== "Restricted",
      "Repository read permission is missing.",
      403,
    );
    ensure(
      v.repo !== "Disconnected",
      "Reconnect the provider before importing.",
      409,
    );
    ensure(
      v.repo !== "No repositories",
      "No authorized repositories were returned.",
      409,
    );
    ensure(
      repositories.includes(v.repo),
      "Repository is outside this project's authorized inventory.",
      403,
    );
    safeName(v.name);
    directory(v.root);
    directory(v.output);
    ensure(
      !scopes.some((x) => x.app.toLowerCase() === v.name.toLowerCase()),
      "Application name already in use.",
      409,
    );
    ensure(
      v.repo !== "examples/plain-html" ||
        (v.mode === "Static" && v.runtime === "HTML"),
      "Plain HTML requires static serving and HTML runtime.",
    );
    const component = manifests.find(
      (entry) => entry.repo === v.repo && entry.root === (v.root ?? ""),
    );
    ensure(
      !v.root || component,
      "Application root is missing from this repository.",
    );
    ensure(
      !component || component.runtime === v.runtime,
      "Choose the build runtime supported by the selected component.",
    );
    ensure(
      v.runtime !== "HTML" || v.mode === "Static",
      "HTML requires static serving.",
    );
    return component;
  };
  const applications = {
    id: "applications",
    group: "Workspace",
    title: "Applications",
    description:
      "Explore environments and connect existing services without recreating them.",
    facts: {
      Project: s.project,
      Environments: String(scopes.length),
      "Serving mode": currentSource.mode,
    },
    sections: [
      section(
        "Environments",
        scopes.map((x) =>
          row(
            x.id,
            {
              Application: x.app,
              Environment: x.environment,
              Region: x.region,
              Revision: x.revision,
            },
            {
              status: x.status,
              tone: x.status === "Stopped" ? "warning" : "success",
              details: {
                identity: x.resource,
                requests: x.requests,
                errorRate: x.errors + "%",
                deployed: x.deployed || "Never",
                previews: x.previews,
              },
              links: [
                contextLink(x),
                go("History", "deployments", x.id),
                go("Health", "health", x.id),
              ],
            },
          ),
        ),
      ),
      section(
        "Service mappings",
        mappings.map((m) =>
          row(
            m.identity,
            { Service: m.service, Region: m.region, Owner: s.app },
            {
              details: { identity: m.identity },
              status: m.status,
              tone: m.status === "Resolved" ? "success" : "warning",
              links: [
                launch("Reconcile", "sync-mapping", { service: m.service }),
              ],
            },
          ),
        ),
        { empty: "No imported services for this environment." },
      ),
      ...(local.plan
        ? [
            section("Resource plan", [
              row(
                s.id,
                {
                  Source: currentSource.repository,
                  Branch: currentSource.branch,
                  Mode: currentSource.mode,
                },
                { details: { ...local.plan, source: currentSource } },
              ),
            ]),
          ]
        : []),
    ],
    actions: [
      action(
        "discover",
        "Discover services",
        "Read a regional inventory without creating or moving services.",
        fields,
        discover,
        { roles: readers, readOnly: true },
      ),
      action(
        "adopt",
        "Adopt service",
        "Save an Iris mapping. The original Cloud Run service is unchanged.",
        [...fields, select("service", "Service", services(s.region))],
        (v) => {
          const id = target(v);
          const existing = mappings.find((m) => m.identity === id);
          if (!existing)
            data.mappings.push({
              scope: s.id,
              identity: id,
              service: v.service,
              region: v.region,
              status: "Resolved",
            });
          const saved = data.mappings.find((m) => m.identity === id);
          ensure(saved?.scope === s.id, "Mapping did not reconcile.", 409);
          return result(
            existing ? "Mapping already exists" : "Service adopted",
            "Provider identity matched the saved mapping. No infrastructure changed.",
            { facts: { Service: saved.identity, Environment: s.environment } },
          );
        },
        {
          preview: (v) => ({
            target: target(v),
            changes: { Owner: s.app, Environment: s.environment },
          }),
        },
      ),
      action(
        "sync-mapping",
        "Reconcile mapping",
        "Recheck an imported service. Keep its original identity even when unresolved.",
        [
          select(
            "service",
            "Service",
            mappings.map((m) => m.service),
          ),
          select("availability", "Inventory response", [
            "Available",
            "Missing",
          ]),
        ],
        (v) => {
          const m = mappings.find((x) => x.service === v.service);
          ensure(m, "No matching service.", 409);
          m.status = v.availability === "Missing" ? "Unresolved" : "Resolved";
          return result("Mapping " + m.status.toLowerCase(), m.identity);
        },
        { rowOnly: true },
      ),
      action(
        "rename",
        "Rename application",
        "Update every environment in this application.",
        [text("name", "Application name", s.app)],
        (v) => {
          safeName(v.name);
          const original = s.app;
          ensure(
            !scopes.some(
              (x) =>
                x.app !== original &&
                x.app.toLowerCase() === v.name.toLowerCase(),
            ),
            "Application name already in use.",
            409,
          );
          for (const stage of scopes.filter((x) => x.app === original))
            stage.app = v.name;
          return result("Application renamed", original + " → " + s.app);
        },
        { roles: admin },
      ),
      action(
        "new-stage",
        "Create environment",
        "Start with a blank stage or copy configuration. Secrets and external senders stay disconnected.",
        planFields,
        (v) => {
          const { shared } = stagePlan(v);
          ensure(
            slug(v.name) &&
              !scopes.some(
                (x) =>
                  x.app === s.app &&
                  x.environment.toLowerCase() === v.name.toLowerCase(),
              ),
            "Use a unique lower-case environment slug.",
          );
          const source =
            v.mode === "Replicate"
              ? { ...currentSource, branch: v.branch }
              : { repository: "Unlinked", branch: v.branch, mode: "Process" };
          return create(s.app, v.name, source, {
            ...v,
            shared,
            credentials: "Not copied",
            notifications: "Disabled",
          });
        },
        {
          preview: (v) => {
            const { shared, cost } = stagePlan(v);
            return {
              target: s.app + " / " + v.name,
              changes: {
                "Estimated baseline": "$" + cost + "/mo plus usage",
                "Source environment": s.environment,
                Credentials: "None copied",
              },
              warnings: shared.length
                ? ["Shared with " + s.environment + " · " + shared.join(", ")]
                : [],
            };
          },
        },
      ),
      action(
        "remove-stage",
        "Retire resources",
        "Remove a disposable stage or its entire application. Current and original stages are protected.",
        [
          select(
            "target",
            "Target",
            openSlots.map((x) =>
              option(x.id, x.app + " / " + x.environment + " · " + x.id),
            ),
          ),
          select("mode", "Remove", ["Environment", "Application"]),
          text("confirmation", "Type the target ID"),
        ],
        (v) => {
          const { target, stages: doomed } = retirement(v);
          ensure(v.confirmation === target.id, "Confirm the exact target ID.");
          for (const item of doomed) ctx.removeStage(item.id);
          data.temporary = data.temporary.filter(
            (id) => !doomed.some((x) => x.id === id),
          );
          return result(
            "Removal verified",
            doomed.length +
              " environment(s) removed. No provider-side deletion.",
          );
        },
        {
          roles: admin,
          destructive: true,
          disabled: openSlots.length
            ? undefined
            : "Create a disposable environment first.",
          preview: (v) => {
            const { target: slot, stages } = retirement(v);
            return {
              target: slot.app + " · " + slot.id,
              changes: {
                Children: stages
                  .map((x) => `${x.environment} (${x.status})`)
                  .join(", "),
                "Effective traffic": "None",
              },
            };
          },
        },
      ),
    ],
  };
  const sources = {
    id: "sources",
    group: "Workspace",
    title: "New application",
    description: "Import a repository or start from a supported template.",
    sections: [
      section(
        "Detected components",
        manifests.map(({ manifest, ...config }) =>
          row(
            config.repo + "/" + config.root,
            {
              Repository: config.repo,
              Directory: config.root || "Repository root",
              Runtime: config.runtime,
              Serving: config.mode,
            },
            {
              details: {
                manifest,
                buildRoot: config.root || "/",
                runtimeRoot: config.root || "/",
                staticOutput:
                  config.mode === "Static" ? config.output || "/" : null,
              },
              links: [launch("Use component", "import-app", config)],
            },
          ),
        ),
        {
          description:
            "These defaults come from fixture manifests. The application root sets both build and runtime context. Review each component as a separate service.",
        },
      ),
      section("Source connection", [
        row(
          "git",
          {
            Provider: "GitHub",
            Access: sourceInProject
              ? "Selected repositories"
              : "Repository unavailable in this project",
            Runtime: currentSource.runtime || "PHP 8.4",
          },
          { details: currentSource },
        ),
      ]),
    ],
    actions: [
      action(
        "import-app",
        "Import repository",
        "Preview the application root, serving mode and build output. Iris creates an isolated environment.",
        sourceFields(repositories, manifests[0]),
        (v) => {
          repoCheck(v);
          if (
            v.mode === "Static" &&
            !["", "dist", "public", "build"].includes(v.output)
          )
            return result(
              "Build failed",
              "The output directory was not produced. No application was published.",
              { status: "failed" },
            );
          return create(
            v.name,
            "Development",
            {
              repository: v.repo,
              branch: v.branch,
              root: v.root,
              mode: v.mode,
              runtime: v.runtime,
              output: v.output ?? "",
            },
            {},
            v.region,
          );
        },
        {
          preview: (v) => {
            const component = repoCheck(v);
            return {
              target: v.repo + "@" + v.branch,
              changes: {
                "Source permissions": "Read files and branch metadata",
                "Detected file":
                  component?.manifest ||
                  "Choose a root or provide build settings",
                "Build and runtime root": v.root || "/",
                "Directory served":
                  v.mode === "Static"
                    ? [v.root, v.output].filter(Boolean).join("/") || "/"
                    : "Runtime process",
              },
            };
          },
        },
      ),
      action(
        "template-app",
        "Use template",
        "Set up a new private sandbox repository and service.",
        [
          select("template", "Template", ["Laravel", "Nuxt", "Static HTML"]),
          text("repo", "New repository", "example-site"),
          text("name", "Application name", "Example site"),
        ],
        (v) => {
          ensure(slug(v.repo), "Use a repository slug.");
          safeName(v.name);
          ensure(
            !scopes.some((x) => x.app.toLowerCase() === v.name.toLowerCase()) &&
              !data.temporary.includes("repo:" + v.repo),
            "Repository or application already exists.",
            409,
          );
          const outcome = create(
            v.name,
            "Development",
            {
              repository: s.project + "/" + v.repo,
              branch: "main",
              runtime: v.template,
              root: "",
              output: "",
              mode: v.template === "Static HTML" ? "Static" : "Process",
            },
            { template: v.template },
          );
          data.temporary.push("repo:" + v.repo);
          return outcome;
        },
        {
          preview: (v) => ({
            target: s.project + "/" + v.repo,
            changes: {
              Resources:
                "Private repository, web service and development environment",
              Permissions: "Create repository, bind sandbox runtime",
            },
          }),
        },
      ),
    ],
  };
  const organizations = {
    id: "organizations",
    group: "Workspace",
    title: "Organizations",
    description:
      "Keep organization setup separate from cloud project provisioning.",
    roles: admin,
    sections: [
      section(
        "Workspaces",
        ctx.organizations.map((name) =>
          row(
            name,
            { Name: name },
            {
              status: ctx.pendingOrganizations.includes(name)
                ? "Plan setup required"
                : "Connected",
            },
          ),
        ),
      ),
    ],
    actions: [
      action(
        "new-org",
        "New organization",
        "Create a workspace shell. Linking an existing project and selecting a plan remain separate.",
        [text("name", "Organization name", "Partner team")],
        (v) => {
          safeName(v.name);
          ensure(
            !ctx.organizations.some(
              (x) => x.toLowerCase() === v.name.toLowerCase(),
            ),
            "This organization already exists.",
            409,
          );
          ctx.organizations.push(v.name);
          ctx.pendingOrganizations.push(v.name);
          return result(
            "Organization created",
            v.name +
              " needs plan setup and an authorized project before workloads can be added.",
          );
        },
        { roles: admin },
      ),
    ],
  };
  const help = {
    id: "support",
    group: "Workspace",
    title: "Account & help",
    description:
      "Use the header to leave the sandbox or sign out of a Google session.",
    roles: ["admin", "operator", "viewer", "finance"],
    sections: [
      section("Current access", [
        row("role", {
          Role: role,
          Organization: s.organization,
          Project: s.project,
        }),
        row(
          "help",
          {
            Support: "Use a sanitized report. Never attach credentials.",
            Reference: "README.md · docs/gcp.md",
            Privacy: "Sandbox data expires with the session.",
          },
          {
            links: [
              go("Access and recovery", "readiness"),
              go("Members", "members"),
            ],
          },
        ),
      ]),
    ],
    actions: [
      action(
        "support-summary",
        "Prepare support details",
        "Review non-sensitive scope information. Nothing is sent.",
        [],
        () =>
          inspect(
            "Support summary",
            "Share this context only with an approved support contact.",
            {
              facts: {
                Environment: s.environment,
                Service: s.resource,
                Revision: s.revision,
                Status: s.status,
              },
            },
          ),
        { roles: ["admin", "operator", "viewer", "finance"], readOnly: true },
      ),
    ],
  };
  return [applications, sources, organizations, help];
}
