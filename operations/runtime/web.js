import {
  action,
  admin,
  ensure,
  go,
  inspect,
  launch,
  number,
  option,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import {
  bounds,
  canWrite,
  checkedOutcome,
  executionDisabled,
  hasDeployment,
  integer,
  isRunning,
  read,
  replicaFields,
  requireDeployment,
  requireRunning,
  runningOnly,
  scopeFacts,
  variants,
} from "./common.js";

const capabilities = {
  startup: ["default", "http", "tcp", "grpc"],
  readiness: ["default", "http", "grpc"],
  liveness: ["default", "http", "grpc"],
};
const types = [
  option("default", "Provider default"),
  option("http", "HTTP endpoint"),
  option("tcp", "TCP socket"),
  option("grpc", "gRPC health service"),
];

const configurationKeys = ["capacity", "runtime", "probe", "cache"];

export function deployedWeb(ctx, state) {
  const serving = ctx.state.delivery?.releases.find(
    (release) => release.revision === ctx.scope.revision,
  );
  if (serving?.webSnapshot) return serving.webSnapshot;
  if (serving) {
    return Object.fromEntries(configurationKeys.map((key) => [key, state.web[key]]));
  }
  const effective = {};
  for (const key of configurationKeys) {
    const applied = state.web.revisions.findLast(
      (entry) => entry.key === key && ctx.state.applied.includes(entry.marker),
    );
    effective[key] = applied?.config ?? state.web[key];
  }
  return effective;
}

function configuredWeb(ctx, state, web, key) {
  return (
    state.web.revisions.findLast(
      (entry) => entry.key === key && ctx.state.pending.includes(entry.marker),
    )?.config ?? web[key]
  );
}

const incompatibleCache =
  "Use the Statamic PHP 8.4 Process fixture in NotaryDash Development.";
const unsupportedCacheRuntime = "Use PHP 8.4 for the Statamic fixture.";
const undeployedCache =
  "Deploy the full static-cache strategy with exactly one replica.";

function cacheSourceDisabled({ scope, state }) {
  if (scope.environment !== "Development")
    return "Use a Development environment.";
  const source = state.source;
  const buildRoot = state.delivery?.config?.root ?? "";
  if (
    scope.project !== "notarydash" ||
    source?.repository !== "examples/statamic" ||
    source.root !== "" ||
    !["", "."].includes(buildRoot) ||
    source.runtime !== "PHP 8.4" ||
    source.mode !== "Process" ||
    source.framework !== "Statamic"
  ) {
    return incompatibleCache;
  }
}

function cacheConfigurationDisabled(ctx, state) {
  const web = deployedWeb(ctx, state);
  return (
    cacheSourceDisabled(ctx) ??
    runningOnly(ctx) ??
    (configuredWeb(ctx, state, web, "runtime").php === "8.4"
      ? undefined
      : unsupportedCacheRuntime)
  );
}

export function captureWeb(ctx, state) {
  const serving = deployedWeb(ctx, state);
  const snapshot = structuredClone(
    Object.fromEntries(
      configurationKeys.map((key) => [
        key,
        configuredWeb(ctx, state, serving, key),
      ]),
    ),
  );
  if (!cacheSourceDisabled(ctx) && snapshot.runtime.php === "8.4") {
    snapshot.statamicFixture = true;
  }
  return snapshot;
}

function servesStatamicFixture(ctx, web) {
  const releases = ctx.state.delivery?.releases ?? [];
  let release = releases.find((item) => item.revision === ctx.scope.revision);
  if (release?.status !== "Deployed") return false;
  const seen = new Set();
  while (
    release?.artifactPromotion ||
    release?.trigger === "Saved redeploy group"
  ) {
    if (seen.has(release.revision)) return false;
    seen.add(release.revision);
    const origin = release.origin;
    release = releases.find((item) => item.revision === origin);
  }
  return (
    web.statamicFixture === true &&
    release?.webSnapshot?.statamicFixture === true
  );
}

function stage(ctx, state, key, config, label) {
  requireRunning(ctx);
  const previous = state.web.revisions.findLast(
    (entry) => entry.key === key && ctx.state.pending.includes(entry.marker),
  );
  if (previous) {
    ctx.state.pending.splice(ctx.state.pending.indexOf(previous.marker), 1);
    state.web.revisions.splice(state.web.revisions.indexOf(previous), 1);
  }
  const marker = `Runtime · ${label} #${++state.serial}`;
  state.web.revisions.push({ key, config, marker });
  ctx.state.pending.push(marker);
  return result(
    "Configuration staged",
    `${label} is included in the next successful deployment. Serving revision ${ctx.scope.revision} remains active until Delivery applies the change.`,
    { links: [go("Review deployment", "deployments")] },
  );
}

export function webView(ctx, state) {
  const { scope } = ctx;
  const web = deployedWeb(ctx, state);
  const capacity = configuredWeb(ctx, state, web, "capacity");
  const runtime = configuredWeb(ctx, state, web, "runtime");
  const probes = configuredWeb(ctx, state, web, "probe");
  const probeKinds = [
    option("startup", "Startup"),
    option("readiness", "Readiness"),
    option("liveness", "Liveness"),
  ];
  const actions = [
    action(
      "runtime-web-capacity",
      "Configure web capacity",
      "Stage a web revision with the selected resource limits.",
      [
        select("cpu", "vCPU", ["1", "2", "4"], String(capacity.cpu)),
        select(
          "memory",
          "Memory (MiB)",
          ["512", "1024", "2048", "4096", "8192"],
          String(capacity.memory),
        ),
        ...replicaFields(capacity.min, capacity.max),
        number(
          "concurrency",
          "Requests per instance",
          capacity.concurrency,
          1,
          200,
        ),
        number(
          "timeout",
          "Request timeout (seconds)",
          capacity.timeout,
          1,
          900,
        ),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        bounds(v.min, v.max);
        integer(v.concurrency, 1, 200, "Requests per instance");
        integer(v.timeout, 1, 900, "Request timeout");
        const memoryRange = {
          1: [512, 4096],
          2: [1024, 8192],
          4: [2048, 8192],
        };
        const limits = memoryRange[v.cpu];
        ensure(
          limits &&
            Number(v.memory) >= limits[0] &&
            Number(v.memory) <= limits[1],
          "Choose supported memory for the selected CPU.",
        );
        const cache = configuredWeb(ctx, state, web, "cache");
        ensure(
          cache.strategy !== "full" || (v.min === 1 && v.max === 1),
          "Full static caching requires exactly one replica.",
          409,
        );
        return (
          checkedOutcome(v.outcome, scope.resource) ??
          stage(
            ctx,
            state,
            "capacity",
            {
              cpu: Number(v.cpu),
              memory: Number(v.memory),
              min: v.min,
              max: v.max,
              concurrency: v.concurrency,
              timeout: v.timeout,
            },
            "Web capacity",
          )
        );
      },
      {
        disabled: runningOnly(ctx),
        preview: (v) => ({
          target: scope.resource,
          changes: {
            "Serving replica limits": `${web.capacity.min}–${web.capacity.max} → ${v.min}–${v.max}`,
            "Serving request timeout": `${web.capacity.timeout}s → ${v.timeout}s`,
            Revision: "Created by the next deployment",
          },
          warnings: [
            `The current revision is ${scope.revision}. Review health and egress after deployment.`,
          ],
        }),
      },
    ),
    action(
      "runtime-web-settings",
      "Configure runtime and references",
      "Review approved sources for PHP, asset builds and the application key reference.",
      [
        select("php", "PHP version", ["8.3", "8.4", "8.5"], runtime.php),
        select(
          "build",
          "Build profile",
          ["Production assets", "Development assets"],
          runtime.build,
        ),
        select(
          "secret",
          "Secret reference",
          ["Application key", "Rotated application key"],
          runtime.secret,
        ),
        number(
          "timeout",
          "Request timeout (seconds)",
          capacity.timeout,
          1,
          900,
        ),
        variants(),
      ],
      (v) => {
        requireRunning(ctx);
        integer(v.timeout, 1, 900, "Request timeout");
        const failure = checkedOutcome(v.outcome, scope.resource);
        if (failure) return failure;
        if (v.timeout !== capacity.timeout)
          stage(
            ctx,
            state,
            "capacity",
            { ...capacity, timeout: v.timeout },
            "Web capacity",
          );
        return stage(
          ctx,
          state,
          "runtime",
          { php: v.php, build: v.build, secret: v.secret },
          "Runtime settings",
        );
      },
      {
        roles: admin,
        disabled: runningOnly(ctx),
        preview: (v) => ({
          changes: {
            "PHP source": `Runtime image → PHP ${v.php}`,
            "Build source": `Repository build profile → ${v.build}`,
            "Application key source": `Secret Manager reference → ${v.secret}`,
          },
        }),
      },
    ),
    ...probeKinds.map(({ value: phase, label }) =>
      action(
        `runtime-web-${phase}-probe`,
        `Configure ${phase} probe`,
        "Stage the probe and review its timeout and cadence before deployment.",
        [
          select(
            "type",
            `${label} probe`,
            types.filter((type) => capabilities[phase].includes(type.value)),
            probes[phase].type,
          ),
          select(
            "path",
            "HTTP health endpoint",
            ["/up", "/health/startup", "/health/ready"],
            probes[phase].path ?? "/up",
            { when: { key: "type", value: "http" } },
          ),
          ...(capabilities[phase].includes("tcp")
            ? [
                number(
                  "tcpPort",
                  "TCP port",
                  probes[phase].port ?? 8080,
                  1024,
                  65535,
                  { when: { key: "type", value: "tcp" } },
                ),
              ]
            : []),
          number(
            "grpcPort",
            "gRPC port",
            probes[phase].port ?? 8080,
            1024,
            65535,
            { when: { key: "type", value: "grpc" } },
          ),
          select(
            "service",
            "gRPC health service",
            [
              "app.health.Readiness",
              "app.health.Liveness",
              "app.health.Startup",
            ],
            probes[phase].service,
            { when: { key: "type", value: "grpc" } },
          ),
          number(
            "deadline",
            "Timeout (seconds)",
            probes[phase].deadline,
            1,
            60,
          ),
          number(
            "interval",
            "Period (seconds)",
            probes[phase].interval,
            1,
            300,
          ),
        ],
        (v) => {
          requireRunning(ctx);
          ensure(
            capabilities[phase].includes(v.type),
            "Choose a probe supported for this phase.",
          );
          integer(v.deadline, 1, 60, "Timeout");
          integer(v.interval, 1, 300, "Period");
          ensure(
            v.deadline < v.interval,
            "The timeout must be shorter than the period.",
          );
          const probe = {
            type: v.type,
            deadline: v.deadline,
            interval: v.interval,
          };
          if (v.type === "http") probe.path = v.path;
          if (v.type === "tcp" || v.type === "grpc") {
            const port = v.type === "tcp" ? v.tcpPort : v.grpcPort;
            integer(port, 1024, 65535, "Probe port");
            probe.port = port;
          }
          if (v.type === "grpc") probe.service = v.service;
          return stage(
            ctx,
            state,
            "probe",
            { ...probes, [phase]: probe },
            `${label} health probe`,
          );
        },
        {
          rowOnly: true,
          disabled: runningOnly(ctx),
          preview: (v) => ({
            changes: {
              Probe: `${probes[phase].type.toUpperCase()} → ${v.type.toUpperCase()}`,
              Traffic:
                "The serving revision remains active until Delivery applies the staged probe",
            },
          }),
        },
      ),
    ),
    action(
      "runtime-web-health",
      "Inspect service health and egress",
      "Check instance health and the revision serving traffic as separate observations.",
      [
        select("phase", "Probe phase", probeKinds),
        select("sample", "Sandbox sample", [
          option("ready", "Healthy and egress allowed"),
          option("timeout", "Probe timed out"),
          option("unhealthy", "Probe returned unhealthy"),
          option("recovered", "Probe recovered"),
          option("blocked", "Egress denied"),
          option("unknown", "Read-back unavailable"),
        ]),
      ],
      (v) => {
        if (v.sample === "unknown")
          return checkedOutcome("unknown", scope.resource);
        if (!hasDeployment(ctx))
          return inspect(
            "Service awaiting deployment",
            "No serving revision is available for health or egress inspection.",
            {
              facts: {
                Revision: "Not deployed",
                "Effective revision traffic": "0%",
              },
            },
          );
        const running = isRunning(ctx);
        const observation = {
          ready: "Healthy",
          timeout: "Timed out",
          unhealthy: "Unhealthy",
          recovered: "Healthy after a failed probe",
          blocked: "Healthy",
        }[v.sample];
        return inspect(
          "Cloud Run sample observed",
          running
            ? "Probe observation and effective traffic are listed independently."
            : "Traffic is suspended. The probe configuration below is historical.",
          {
            facts: {
              Revision: scope.revision,
              "Instance health": running ? observation : "Suspended",
              Probe: web.probe[v.phase].type,
              "Effective revision traffic": running
                ? Object.entries(ctx.state.traffic)
                    .map(([revision, share]) => revision + " " + share + "%")
                    .join(", ")
                : "0%",
              Egress: running
                ? v.sample === "blocked"
                  ? "Denied by fixture policy"
                  : "Fixture endpoint reachable"
                : "Inactive",
            },
            links: [go("View logs", "logs")],
          },
        );
      },
      read,
    ),
    action(
      "runtime-cache-strategy",
      "Configure Statamic static cache",
      "Stage the full static-cache strategy in Development with one web replica.",
      [
        select(
          "strategy",
          "Page cache strategy",
          [
            option("dynamic", "Dynamic rendering"),
            option("full", "Statamic full static cache"),
          ],
          configuredWeb(ctx, state, web, "cache").strategy,
        ),
      ],
      (v) => {
        requireRunning(ctx);
        const sourceDisabled = cacheSourceDisabled(ctx);
        ensure(!sourceDisabled, sourceDisabled, 403);
        const configurationDisabled = cacheConfigurationDisabled(ctx, state);
        ensure(!configurationDisabled, configurationDisabled, 409);
        const stagedCapacity = configuredWeb(
          ctx,
          state,
          deployedWeb(ctx, state),
          "capacity",
        );
        const webOverrides = state.overrides.some(
          (item) =>
            item.target === "web" &&
            (item.kind === "weekly" || item.end > state.clock),
        );
        ensure(
          v.strategy !== "full" ||
            (stagedCapacity.min === 1 &&
              stagedCapacity.max === 1 &&
              !webOverrides),
          "Use exactly one web replica and remove web capacity overrides before enabling full static caching.",
          409,
        );
        return stage(
          ctx,
          state,
          "cache",
          { strategy: v.strategy },
          "Statamic cache strategy",
        );
      },
      {
        roles: admin,
        disabled: cacheConfigurationDisabled(ctx, state),
      },
    ),
    ...cacheActions(ctx, state),
  ];
  const cache = state.web.cacheRun;
  return {
    id: "runtime-web",
    group: "Runtime",
    title: "Web service",
    description:
      "Review Cloud Run capacity, probes, runtime settings and the Statamic cache.",
    facts: {
      ...scopeFacts(ctx),
      "Serving revision": scope.revision,
      ...(ctx.state.delivery?.releases.some(
        (release) => release.revision === scope.revision && !release.webSnapshot,
      )
        ? { "Runtime evidence": "Historical configuration unavailable. Showing fixture defaults." }
        : {}),
      "Runtime image": `PHP ${web.runtime.php}`,
      "Build profile": web.runtime.build,
      "Application key": web.runtime.secret + " (reference)",
      "Static cache": web.cache.strategy === "full" ? "Full" : "Dynamic",
    },
    links: [
      go("Workloads", "workloads"),
      go("Deployments", "deployments"),
      go("Schedules", "runtime-schedules"),
    ],
    sections: [
      section("Serving capacity", [
        row(
          "web-capacity",
          {
            Compute: `${web.capacity.cpu} vCPU · ${web.capacity.memory} MiB`,
            Replicas: `${web.capacity.min}–${web.capacity.max}`,
            "Requests / instance": String(web.capacity.concurrency),
            Timeout: `${web.capacity.timeout}s`,
          },
          {
            details: {
              revision: scope.revision,
              traffic: isRunning(ctx) ? ctx.state.traffic : {},
            },
          },
        ),
      ]),
      section(
        "Health probes",
        Object.entries(web.probe).map(([phase, probe]) =>
          row(
            phase,
            {
              Phase: phase,
              Mode: probe.type.toUpperCase(),
              Timeout: `${probe.deadline}s`,
              Period: `${probe.interval}s`,
            },
            {
              details: probe,
              links: canWrite(ctx)
                ? [launch("Configure probe", `runtime-web-${phase}-probe`)]
                : [],
            },
          ),
        ),
      ),
      section(
        "Staged runtime changes",
        state.web.revisions
          .filter((entry) => ctx.state.pending.includes(entry.marker))
          .map((entry) =>
            row(
              entry.marker,
              { Change: entry.marker, State: "Awaiting deployment" },
              { details: entry.config },
            ),
          ),
        { empty: "No pending web configuration." },
      ),
      section(
        "Static cache observations",
        cache
          ? [
              row("cache", {
                Revision: cache.revision,
                Content: String(cache.content),
                "Static file": cache.warm ? `Content ${cache.cached}` : "Cold",
                State:
                  cache.revision === scope.revision
                    ? "Current"
                    : "Previous release",
              }),
            ]
          : [],
        { empty: "No static response has been sampled." },
      ),
    ],
    actions,
  };
}

function cacheActions(ctx, state) {
  const { scope } = ctx;
  const readiness = () => {
    const web = deployedWeb(ctx, state);
    if (
      web.cache.strategy !== "full" ||
      web.capacity.min !== 1 ||
      web.capacity.max !== 1
    ) {
      return undeployedCache;
    }
    if (web.runtime.php !== "8.4") return unsupportedCacheRuntime;
    if (!(ctx.state.traffic[scope.revision] > 0)) {
      return "Route traffic to the deployed Statamic release before sampling.";
    }
    if (!servesStatamicFixture(ctx, web)) {
      return "Deploy a release built from the Statamic PHP 8.4 Process fixture.";
    }
  };
  const disabled =
    cacheConfigurationDisabled(ctx, state) ??
    executionDisabled(ctx) ??
    readiness();
  const getCache = () => {
    const sourceDisabled = cacheSourceDisabled(ctx);
    ensure(!sourceDisabled, sourceDisabled, 403);
    requireDeployment(ctx);
    const reason = cacheConfigurationDisabled(ctx, state) ?? readiness();
    ensure(!reason, reason, 409);
    const previous = state.web.cacheRun;
    if (previous?.revision === scope.revision) return previous;
    return (state.web.cacheRun = {
      revision: scope.revision,
      content: previous?.content ?? 1,
      warm: false,
      cached: null,
    });
  };
  return [
    action(
      "runtime-cache-request",
      "Sample Statamic response",
      "Sample a public page, form submission or live preview against the serving release.",
      [
        select("request", "Request", [
          option("page", "GET /about"),
          option("form", "POST /contact"),
          option("preview", "Live preview of /about"),
        ]),
      ],
      (v) => {
        const cache = getCache();
        if (v.request !== "page")
          return result(
            "Dynamic response observed",
            "The request went through Statamic without reading or warming the static file.",
            {
              facts: {
                Revision: scope.revision,
                Response:
                  v.request === "form"
                    ? "Form accepted (fixture)"
                    : "Unpublished preview rendered",
              },
            },
          );
        const hit = cache.warm;
        cache.warm = true;
        cache.cached = cache.content;
        return result(
          hit ? "Static file served" : "Static file generated",
          hit
            ? "The fixture served the cached public page directly."
            : "The first public request generated a fresh file for this revision.",
          {
            facts: {
              Revision: scope.revision,
              "Content version": String(cache.cached),
              "Cache result": hit ? "HIT" : "MISS",
            },
          },
        );
      },
      { disabled },
    ),
    action(
      "runtime-cache-publish",
      "Publish fixture content",
      "Publish a synthetic change and invalidate the cached public page.",
      [],
      () => {
        const cache = getCache();
        cache.content++;
        cache.warm = false;
        cache.cached = null;
        return result(
          "Static file invalidated",
          "Sample the public page again to verify that the latest content generates a fresh static file.",
          {
            facts: {
              "Content version": String(cache.content),
              Revision: cache.revision,
            },
          },
        );
      },
      { disabled },
    ),
  ];
}
