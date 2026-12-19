import { redeployGroup } from "./redeploy-group.js";
import { applySecretReferences, captureSecretReferences, hasActiveSecretReferences } from "../governance/security.js";
import { createHash } from "node:crypto";
import {
  action,
  ensure,
  go,
  inspect,
  launch,
  manage,
  readers,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";

import { runtimeState } from "../runtime/index.js";
import { captureWeb, deployedWeb } from "../runtime/web.js";
import { schedulerOwner } from "../runtime/schedules.js";

export function views(ctx) {
  const { state, scope } = ctx;
  const runtime = runtimeState(ctx);
  const d = (state.delivery ??= {
    releases:
      scope.deployed && scope.revision !== "Not deployed"
        ? [
            {
              revision: scope.revision,
              webSnapshot: structuredClone(deployedWeb(ctx, runtime)),
              commit: "a12bc34",
              status: "Deployed",
              build: "Finished with warnings",
              traffic: "Routed",
              post: "Succeeded",
              reason: "",
              image: "sha256:verified42",
              secret: "version 3",
              path: "/workspace",
            },
            {
              revision: scope.revision + "-previous",
              commit: "9ab1234",
              status: "Deployed",
              build: "Finished",
              traffic: "Previous",
              post: "Succeeded",
              reason: "",
              image: "sha256:verified41",
              secret: "version 2",
              path: "/var/www/html",
            },
            {
              revision: scope.revision + "-failed",
              commit: "bad1234",
              status: "Failed",
              build: "Failed",
              traffic: "Not routed",
              post: "Not started",
              reason: "Build command failed",
              image: "",
              secret: "version 2",
              path: "/workspace",
            },
            {
              revision: scope.revision + "-canceled",
              commit: "can1234",
              status: "Canceled",
              build: "Canceled",
              traffic: "Not routed",
              post: "Not started",
              reason: "Unknown",
              image: "",
              secret: "version 2",
              path: "/workspace",
            },
          ]
        : [],
    config: {
      branch: state.source?.branch ?? "main",
      root: state.source?.root ?? ".",
      output: state.source?.output ?? "",
      packages: "none",
      automatic: false,
    },
    previews: [],
    rule: {
      branch: "feature",
      wildcard: false,
      autoDelete: true,
      database: "new scale-to-zero",
      compute: "scale-to-zero",
      sockets: "none",
      email: "disabled",
      cache: "new",
      storage: "none",
      secret: "none",
      monitoring: "inherit",
    },
    serial: 0,
  });
  d.rules ??= {};
  d.openPrs ??= ["5", "41", "42", "43", "55"];
  d.storedPaths ??= {
    cache: "/var/www/html/storage/cache.php",
    uploads: "/var/www/html/storage/uploads",
  };
  d.appliedConfig ??= { ...d.config };
  const pipelineChange = "Delivery pipeline configuration";
  const matches = (marker, label) =>
    marker === label || marker.startsWith(label + " #");
  const verifyRollbackReferences = (release) =>
    ensure(
      release.secretReferences || !hasActiveSecretReferences(ctx),
      "The target revision has unknown secret versions for currently bound references.",
      409,
    );
  const secretMetadata = (references) => {
    if (!references || ctx.member || !["admin", "operator"].includes(ctx.role))
      return "Unknown";
    const entries = Object.entries(references);
    if (!entries.length) return "None";
    return ctx.role === "admin" ? references : entries.map(([, version]) => version);
  };
  const applyCaptured = (r) => {
    applySecretReferences(ctx, r.secretReferences, r.pending);
    d.appliedConfig = { ...r.config };
    d.appliedPipeline = r.pipeline ? { ...r.pipeline } : null;
    for (const change of r.pending) {
      if (r.post === "Failed" && matches(change, pipelineChange)) continue;
      const index = state.pending.indexOf(change);
      if (index !== -1) {
        state.pending.splice(index, 1);
        state.applied.push(change);
      }
    }
  };
  const running = () =>
    ensure(
      scope.status !== "Stopped",
      "Environment is stopped. Start it before deploying.",
      409,
    );
  const release = (revision) => {
    const r = d.releases.find((x) => x.revision === revision);
    ensure(r, "Release no longer exists.", 409);
    return r;
  };
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const resolveBuild = (ref, branch = null) => {
    ensure(["main", "previous"].includes(ref), "Select a known commit.");
    const commit =
      branch && branch !== "main"
        ? digest("fixture-branch:" + branch).slice(0, 12)
        : ref === "main"
          ? "a12bc34"
          : "9ab1234";
    return {
      commit,
      image:
        "sha256:" +
        digest(JSON.stringify([commit, d.config, d.pipeline || null])),
    };
  };
  const ready = () => {
    running();
    ensure(
      !d.releases.some((x) =>
        ["Queued", "Building", "Preparing", "Deploying", "Unknown"].includes(
          x.status,
        ),
      ),
      "A deployment is already in progress.",
      409,
    );
  };
  const pushReady = (branch) => {
    ready();
    ensure(d.appliedConfig.automatic, "Automatic deployment is disabled.", 409);
    ensure(
      branch === d.appliedConfig.branch,
      "Push does not match the configured branch.",
      409,
    );
  };
  const redeployArtifact = (revision) => {
    ready();
    const r = release(revision);
    ensure(
      r.status === "Deployed" && r.image && r.commit,
      "Select a deployed release with an immutable artifact.",
      409,
    );
    return r;
  };
  const stagedTypes = {
    "Delivery build configuration": "build",
    [pipelineChange]: "pipeline",
  };
  const stageConfig = (label) => {
    state.pending = state.pending.filter((marker) => !matches(marker, label));
    d.changeSequence = (d.changeSequence ?? 0) + 1;
    state.pending.push(label + " #" + d.changeSequence);
  };
  const stagedChanges = () => {
    const runtime = state.runtime;
    return state.pending.map((marker) => {
      for (const [label, type] of Object.entries(stagedTypes)) {
        if (matches(marker, label)) {
          return type === "build"
            ? {
                Change: label,
                Before: { ...d.appliedConfig },
                After: { ...d.config },
              }
            : {
                Change: label,
                Before: d.appliedPipeline ?? "None configured",
                After: d.pipeline,
                ...(d.releases.some(
                  (r) => r.post === "Failed" && r.pending?.includes(marker),
                )
                  ? { Verification: "Post-deploy check failed. Retry to verify." }
                  : {}),
              };
        }
      }
      const webChange = runtime?.web.revisions.find(
        (change) => change.marker === marker,
      );
      if (webChange) {
        return {
          Change: marker,
          Before: deployedWeb(ctx, runtime)[webChange.key],
          After: webChange.config,
        };
      }
      const scheduler = runtime?.scheduler.changes?.find(
        (change) => change.marker === marker,
      );
      if (scheduler) {
        const { target, wake } = scheduler;
        const previous = schedulerOwner(ctx, runtime);
        return {
          Change: "Framework scheduler",
          Before: { target: previous.target, wake: previous.wake },
          After: { target, wake },
        };
      }
      if (marker.startsWith("Secret ")) {
        if (ctx.role !== "admin")
          return {
            Change: "Secret binding",
            Before: "Current reference",
            After: "Staged reference change",
          };
        const secret = ctx.org.governance?.secrets.find((item) =>
          item.bindings.some(
            (binding) => binding.id === scope.id && binding.marker === marker,
          ),
        );
        const binding = secret?.bindings.find(
          (item) => item.id === scope.id && item.marker === marker,
        );
        return {
          Change: secret ? "Secret binding · " + secret.key : "Secret binding",
          Before: binding
            ? binding.active === null
              ? "Unbound"
              : "Version " + binding.active
            : "Current reference",
          After: binding
            ? binding.next === null
              ? "Unbound"
              : "Version " + binding.next
            : "Staged reference",
        };
      }
      const mail = ctx.org.integrations?.mail?.attachments?.[scope.id];
      if (mail?.marker === marker) {
        const sender = (value) =>
          value
            ? { Sender: value.sender, Name: value.name, "Key reference": value.key }
            : "Detached";
        return {
          Change: "Email sender",
          Before: sender(mail.active),
          After: sender(mail.desired),
        };
      }
      const gateway = ctx.org.integrations?.gateway?.attachments?.[scope.id];
      if (gateway?.marker === marker) {
        return {
          Change: "Model gateway",
          Before: gateway.active?.key ?? "Detached",
          After: gateway.desired?.key ?? "Detached",
        };
      }
      return { Change: marker, Before: "Currently applied", After: "Staged" };
    });
  };
  const stagedDetails = () => ({
    Service: scope.resource,
    Prerequisites: [
      "Environment running",
      "Source and build ready",
      ...(d.pipeline?.migration === "required"
        ? ["Required migration passes"]
        : []),
    ],
    "Staged changes": stagedChanges(),
  });
  const servingWebSnapshot = () =>
    d.releases.find((r) => r.revision === scope.revision)?.webSnapshot
      ?? "Historical runtime evidence unavailable";
  const reviewDetails = (artifact, summary) => ({
    target: scope.resource,
    summary,
    changes: {
      Commit: artifact.commit,
      Image: artifact.image,
      "Applied settings": { ...d.appliedConfig },
      "Intended settings": { ...d.config },
      "Web configuration": {
        Before: servingWebSnapshot(),
        After: captureWeb(ctx, runtime),
      },
      Pending: String(state.pending.length),
      "Secret reference versions at review": secretMetadata(captureSecretReferences(ctx)),
      ...stagedDetails(),
      Migration: d.pipeline?.migration || "None configured",
      Pipeline: d.pipeline ? { ...d.pipeline } : "None configured",
    },
    warnings: [
      "A successful release changes traffic. Review schema and dependency compatibility.",
    ],
  });
  const add = (
    commit,
    outcome,
    origin = "",
    artifact = null,
    branch = null,
  ) => {
    ready();
    const resolved = artifact || resolveBuild(commit, branch);
    const sourceFailure =
      !artifact && d.sourceAccess === false
        ? "Read-only repository token issuance failed"
        : !artifact &&
            state.source?.mode === "Static" &&
            (d.config.output || state.source?.output) === "missing"
          ? "Static output directory was not found"
          : "";
    const pipelineFailure =
      d.pipeline?.migration === "required" && d.migrationResult === "failed"
        ? "Required migration failed"
        : "";
    if (sourceFailure || pipelineFailure) outcome = "build-failure";
    ensure(
      !d.releases.some(
        (x) =>
          x.status === "Queued" ||
          x.status === "Building" ||
          x.status === "Preparing" ||
          x.status === "Deploying" ||
          x.status === "Unknown",
      ),
      "A deployment is already in progress.",
      409,
    );
    ensure(["main", "previous"].includes(commit), "Select a known commit.");
    ensure(
      [
        "success",
        "queued",
        "unknown",
        "build-failure",
        "post-failure",
      ].includes(outcome),
      "Select a valid outcome.",
    );
    const revision = scope.resource.split("/").at(-1) + "-sim-" + ++d.serial;
    const r = {
      revision,
      webSnapshot: captureWeb(ctx, runtime),
      commit: resolved.commit,
      status:
        outcome === "queued"
          ? "Queued"
          : outcome === "unknown"
            ? "Unknown"
            : outcome === "build-failure"
              ? "Failed"
              : "Deployed",
      build: artifact
        ? "Skipped (reused artifact)"
        : outcome === "build-failure"
          ? "Failed"
          : outcome === "queued" || outcome === "unknown"
            ? "Pending"
            : "Finished",
      traffic: "Not routed",
      post: "Not started",
      reason:
        outcome === "build-failure"
          ? sourceFailure ||
            pipelineFailure ||
            (artifact ? "Target deployment failed" : "Build command failed")
          : "",
      image: resolved.image,
      secret: "version 3",
      path: "/workspace",
      origin,
      artifactPromotion: !!artifact,
      failurePhase:
        outcome === "build-failure" ? (artifact ? "deploy" : "build") : "",
      trigger: "Manual",
      branch: branch || d.config.branch,
      packageAvailability:
        state.source?.mode === "Static" ? "Build only" : "Build and runtime",
      pathCheck: d.storedPaths.cache.startsWith("/workspace/")
        ? "Resolved refreshed cache path"
        : "Stored cache path may be stale",
      config: { ...d.config },
      pipeline: d.pipeline ? { ...d.pipeline } : null,
      pending: [...state.pending],
      secretReferences: captureSecretReferences(ctx),
    };
    d.releases.unshift(r);
    state.latestBuilt = revision;
    if (r.status === "Deployed") {
      r.traffic = "Routed";
      r.post = outcome === "post-failure" ? "Failed" : "Succeeded";
      scope.revision = revision;
      if (scope.status === "Ready") scope.status = "Running";
      scope.deployed = new Date().toISOString();
      state.traffic = { [revision]: 100 };
      state.latestReady = revision;
      applyCaptured(r);
    }
    return result(
      "Deployment " + r.status,
      r.post === "Failed"
        ? "Traffic switched; post-deploy command failed. Review deployment logs and any remaining staged changes."
        : `Release ${revision}; traffic ${r.traffic.toLowerCase()}.`,
      {
        status:
          r.post === "Failed"
            ? "partial"
            : ["Queued", "Unknown"].includes(r.status)
              ? "pending"
              : "verified",
      },
    );
  };
  // Infer only phases supported by the recorded lifecycle state.
  const phases = (r) => {
    const reused = r.artifactPromotion;
    const skipped = "Skipped (reused artifact)";
    const queued = r.status === "Queued";
    const unknown = r.status === "Unknown";
    const early = ["Building", "Preparing"].includes(r.status);
    const deploying = r.status === "Deploying";
    const canceled = r.status === "Canceled";
    const failed = r.status === "Failed";
    const canceledQueued =
      canceled && (!r.canceledFrom || r.canceledFrom === "Queued");
    const observed = {
      provision: unknown
        ? "Unknown"
        : queued
          ? "Not started"
          : canceledQueued
            ? "Canceled"
            : "Finished",
      build: reused
        ? skipped
        : unknown || (failed && r.failurePhase === "unknown")
          ? "Unknown"
          : r.build,
      push: reused
        ? skipped
        : unknown || (failed && r.failurePhase === "unknown")
          ? "Unknown"
          : failed && r.failurePhase === "deploy"
            ? "Finished"
            : queued || early || failed || canceled
              ? "Not started"
              : "Finished",
      deploy: unknown
        ? "Unknown"
        : deploying
          ? "Running"
          : failed && r.failurePhase === "unknown"
            ? "Unknown"
            : failed && (reused || r.failurePhase === "deploy")
              ? "Failed"
              : queued || early || failed || canceled
                ? "Not started"
                : "Finished",
      post: unknown ? "Unknown" : r.post,
    };
    if (failed && r.reconciledFrom) {
      const from = r.reconciledFrom;
      const started = ["Building", "Preparing", "Deploying"].includes(from);
      const reachedDeploy = from === "Deploying";
      return {
        provision: started ? "Finished" : "Unknown",
        build: reused ? skipped : reachedDeploy ? "Finished" : "Unknown",
        push: reused ? skipped : reachedDeploy ? "Finished" : "Unknown",
        deploy: "Unknown",
        post: "Unknown",
      };
    }
    return observed;
  };
  const revisions = d.releases.map((x) => x.revision);
  const previewPrs = d.previews.map((p) => p.pr);
  const openPreviewPrs = previewPrs.filter((pr) => d.openPrs.includes(pr));
  const wildcardPrs = d.previews.filter((p) => p.wildcard).map((p) => p.pr);
  const noPreviews = previewPrs.length
    ? undefined
    : "No preview environments exist.";
  const noOpenPreviews =
    noPreviews ||
    (openPreviewPrs.length
      ? undefined
      : "No previews have an open pull request.");
  const actions = [
    action(
      "review-staged-deployment",
      "Review staged changes",
      "Inspect saved changes waiting for the next revision.",
      [],
      () =>
        result("Staged changes reviewed", "Saved changes remain pending.", {
          status: "inspected",
          facts: {
            Service: scope.resource,
            Pending: String(state.pending.length),
          },
        }),
      {
        rowOnly: true,
        readOnly: true,
        disabled: state.pending.length ? undefined : "No pending changes.",
        preview: () => ({ target: scope.resource, changes: stagedDetails() }),
      },
    ),
    action(
      "start-deployment",
      "Deploy",
      "Review the selected commit, configuration and migration impact.",
      [
        select("commit", "Commit", ["main", "previous"], "main"),
        select(
          "outcome",
          "Simulated outcome",
          ["success", "queued", "unknown", "build-failure", "post-failure"],
          "success",
        ),
      ],
      (v) => add(v.commit, v.outcome),
      {
        disabled:
          scope.status === "Stopped" ? "Environment is stopped." : undefined,
        preview: (v) => {
          ready();
          return reviewDetails(
            resolveBuild(v.commit),
            `Build ${v.commit} and deploy the resulting image.`,
          );
        },
      },
    ),
    action(
      "push-deployment",
      "Simulate repository push",
      "Trigger a deployment only when the applied branch rule permits it.",
      [text("branch", "Pushed branch", d.appliedConfig.branch)],
      (v) => {
        pushReady(v.branch);
        const outcome = add("main", "success", "", null, v.branch);
        d.releases[0].trigger = "Push";
        return outcome;
      },
      {
        preview: (v) => {
          pushReady(v.branch);
          const details = reviewDetails(
            resolveBuild("main", v.branch),
            `Build pushed branch ${v.branch}.`,
          );
          details.changes.Branch = v.branch;
          return details;
        },
      },
    ),
    action(
      "redeploy",
      "Redeploy release",
      "Reuse a release artifact using current configuration.",
      [select("revision", "Release", revisions, revisions[0])],
      (v) => {
        const r = redeployArtifact(v.revision);
        return add(
          "previous",
          "success",
          r.revision,
          r,
          r.branch || r.config?.branch,
        );
      },
      {
        preview: (v) => {
          const r = redeployArtifact(v.revision);
          const details = reviewDetails(
            r,
            `Reuse the artifact from ${r.revision}.`,
          );
          details.changes["Origin revision"] = r.revision;
          return details;
        },
      },
    ),
    action(
      "advance-deployment",
      "Advance deployment phase",
      "Record a simulated provider phase while keeping the current release serving.",
      [
        select("revision", "In-flight release", revisions, revisions[0]),
        select("phase", "Next phase", ["building", "deploying"], "building"),
      ],
      (v) => {
        running();
        const r = release(v.revision);
        ensure(
          (r.status === "Queued" && v.phase === "building") ||
            (["Building", "Preparing"].includes(r.status) &&
              v.phase === "deploying"),
          "Deployment phase is no longer eligible.",
          409,
        );
        r.status =
          v.phase === "building"
            ? r.artifactPromotion
              ? "Preparing"
              : "Building"
            : "Deploying";
        if (!r.artifactPromotion)
          r.build = v.phase === "building" ? "Running" : "Finished";
        return result(
          "Deployment phase updated",
          `${r.revision} is ${r.status.toLowerCase()}; current traffic remains unchanged.`,
        );
      },
    ),
    action(
      "reconcile-deployment",
      "Reconcile deployment",
      "Record the confirmed result of an in-flight simulated run.",
      [
        select("revision", "Release", revisions, revisions[0]),
        select("outcome", "Confirmed result", ["success", "failed"], "success"),
      ],
      (v) => {
        running();
        const r = release(v.revision);
        ensure(
          ["Queued", "Building", "Preparing", "Deploying", "Unknown"].includes(
            r.status,
          ),
          "Release is no longer in flight.",
          409,
        );
        ensure(
          ["success", "failed"].includes(v.outcome),
          "Select a confirmed outcome.",
        );
        if (v.outcome === "failed") {
          const previousStatus = r.status;
          r.status = "Failed";
          r.reconciledFrom = previousStatus;
          r.failurePhase = "unknown";
          r.reason = "Deployment failed; phase unknown";
          const promotion = (ctx.org.delivery?.promotions || []).find(
            (p) => p.target === scope.id && p.targetRevision === r.revision,
          );
          if (promotion) promotion.status = "Failed";
          return result(
            "Deployment failed",
            "Serving traffic remains unchanged.",
          );
        }
        r.status = "Deployed";
        if (!r.artifactPromotion) r.build = "Finished";
        r.traffic = "Routed";
        r.post = "Succeeded";
        scope.revision = r.revision;
        if (scope.status === "Ready") scope.status = "Running";
        scope.deployed = new Date().toISOString();
        state.traffic = { [r.revision]: 100 };
        state.latestReady = r.revision;
        applyCaptured(r);
        const promotion = (ctx.org.delivery?.promotions || []).find(
          (p) => p.target === scope.id && p.targetRevision === r.revision,
        );
        if (promotion) promotion.status = "Deployed; smoke checks pending";
        return result(
          "Deployment confirmed",
          `Traffic now serves ${r.revision}.`,
        );
      },
    ),
    action(
      "cancel-deployment",
      "Cancel deployment",
      "Cancel a queued or building deployment without changing serving traffic.",
      [],
      () => {
        const r = d.releases.find((x) =>
          ["Queued", "Building", "Preparing"].includes(x.status),
        );
        ensure(r, "No deployment can be canceled.", 409);
        r.canceledFrom = r.status;
        r.status = "Canceled";
        if (!r.artifactPromotion) r.build = "Canceled";
        r.reason = "Canceled by operator";
        const promotion = (ctx.org.delivery?.promotions || []).find(
          (p) => p.target === scope.id && p.targetRevision === r.revision,
        );
        if (promotion) promotion.status = "Canceled";
        return result(
          "Deployment canceled",
          "Serving traffic remains unchanged.",
        );
      },
      {
        roles: ["admin"],
        disabled: d.releases.some((r) =>
          ["Queued", "Building", "Preparing"].includes(r.status),
        )
          ? undefined
          : "No queued or building deployment can be canceled.",
      },
    ),
    action(
      "rollback-traffic",
      "Roll back traffic",
      "Route traffic to a healthy revision with its captured web configuration.",
      [
        select("revision", "Revision", revisions, revisions[1]),
        toggle(
          "compatible",
          "Application, database and secret references are compatible",
          false,
        ),
      ],
      (v) => {
        running();
        ensure(
          !d.releases.some((x) =>
            [
              "Queued",
              "Building",
              "Preparing",
              "Deploying",
              "Unknown",
            ].includes(x.status),
          ),
          "A deployment is in progress.",
          409,
        );
        const r = release(v.revision);
        ensure(
          r.status === "Deployed",
          "Choose a healthy deployed revision.",
          409,
        );
        verifyRollbackReferences(r);
        ensure(v.compatible, "Confirm compatibility before routing.", 409);
        state.traffic = { [r.revision]: 100 };
        scope.revision = r.revision;
        applySecretReferences(ctx, r.secretReferences);
        return result(
          "Traffic routed",
          `All traffic now targets ${r.revision}. Unapplied changes remain staged.`,
        );
      },
      {
        destructive: true,
        preview: (v) => {
          const target = release(v.revision);
          verifyRollbackReferences(target);
          return {
            target: scope.resource,
            summary: `Route traffic to ${v.revision}.`,
            changes: {
              "Current traffic": { ...state.traffic },
              "Proposed traffic": { [v.revision]: 100 },
              "Web configuration": {
                Before: servingWebSnapshot(),
                After:
                  release(v.revision).webSnapshot ??
                  "Historical runtime evidence unavailable",
              },
              "Target secret reference versions": secretMetadata(target.secretReferences),
            },
            warnings: [
              "Configuration and secret recovery are separate; verify database compatibility.",
            ],
          };
        },
      },
    ),
    action(
      "configure-build",
      "Configure build",
      "Stage source and build settings for the next deployment.",
      [
        text("branch", "Branch", d.config.branch),
        text("root", "Application root", d.config.root, {
          optional: true,
          description: "Empty means repository root.",
        }),
        text("output", "Static output directory", d.config.output, {
          optional: true,
        }),
        select(
          "packages",
          "Runtime packages",
          ["none", "image-tools", "database-client"],
          d.config.packages,
        ),
        toggle("automatic", "Deploy on push", d.config.automatic),
      ],
      (v) => {
        ensure(
          /^[\w./-]+$/.test(v.branch) &&
            (v.root === "" ||
              (/^[\w./-]+$/.test(v.root) &&
                !v.root.includes("..") &&
                !v.root.startsWith("/"))),
          "Choose a valid branch and application root.",
        );
        ensure(
          !v.output ||
            (/^[\w./-]+$/.test(v.output) &&
              !v.output.includes("..") &&
              !v.output.startsWith("/")),
          "Choose a valid output directory.",
        );
        ensure(
          ["none", "image-tools", "database-client"].includes(v.packages) &&
            typeof v.automatic === "boolean",
          "Choose valid build settings.",
        );
        ensure(
          v.packages === "none" || d.packageEligible !== false,
          "Selected package is not eligible for this plan and runtime.",
          409,
        );
        d.config = { ...v };
        stageConfig("Delivery build configuration");
        return result(
          "Build configuration staged",
          "Changes take effect on the next successful deployment.",
        );
      },
    ),
    action(
      "configure-preview",
      "Configure preview automation",
      "Choose a branch filter and settings for new previews.",
      [
        text("branch", "Branch filter", d.rule.branch),
        toggle("wildcard", "Enable one-level wildcard HTTPS", d.rule.wildcard),
        toggle("autoDelete", "Delete on pull request close", d.rule.autoDelete),
      ],
      (v) => {
        ensure(/^[\w./-]+$/.test(v.branch), "Enter a valid branch filter.");
        ensure(
          typeof v.wildcard === "boolean" && typeof v.autoDelete === "boolean",
          "Choose valid preview settings.",
        );
        d.rule = { ...d.rule, ...v };
        return result(
          "Preview rule saved",
          "Existing previews retain their hostname settings.",
        );
      },
    ),
    action(
      "create-preview-rule",
      "Add preview automation",
      "Choose isolated replication and hostname settings for a new automation.",
      [
        text("name", "Rule name", "experiments"),
        text("branch", "Branch filter", "feature"),
        select(
          "database",
          "Database",
          ["new scale-to-zero", "new", "shared", "none"],
          "new scale-to-zero",
        ),
        select(
          "compute",
          "Compute",
          ["scale-to-zero", "current"],
          "scale-to-zero",
        ),
        select("sockets", "WebSockets", ["none", "new", "shared"], "none"),
        select("email", "Email", ["disabled", "sink"], "disabled"),
        select("cache", "Cache", ["new", "shared", "none"], "new"),
        select("storage", "Object storage", ["new", "shared", "none"], "none"),
        select(
          "secret",
          "Linked secret reference",
          ["none", "service-token-ref"],
          "none",
        ),
        select(
          "monitoring",
          "Error monitoring",
          ["inherit", "enabled", "disabled"],
          "inherit",
        ),
        toggle("wildcard", "Enable wildcard HTTPS", false),
        toggle("autoDelete", "Delete on close", true),
      ],
      (v) => {
        ensure(
          /^[a-z][a-z0-9-]{1,30}$/.test(v.name) &&
            v.name !== "default" &&
            !d.rules[v.name],
          "Choose a unique rule name.",
        );
        ensure(/^[\w./-]+$/.test(v.branch), "Enter a valid branch filter.");
        ensure(
          ["new scale-to-zero", "new", "shared", "none"].includes(v.database) &&
            typeof v.wildcard === "boolean" &&
            typeof v.autoDelete === "boolean",
          "Choose valid replication settings.",
        );
        const { compute, sockets, email } = v;
        ensure(
          ["scale-to-zero", "current"].includes(compute) &&
            ["none", "new", "shared"].includes(sockets) &&
            ["disabled", "sink"].includes(email),
          "Choose valid preview resource settings.",
        );
        const { cache, storage, secret, monitoring } = v;
        ensure(
          ["new", "shared", "none"].includes(cache) &&
            ["new", "shared", "none"].includes(storage) &&
            ["none", "service-token-ref"].includes(secret) &&
            ["inherit", "enabled", "disabled"].includes(monitoring),
          "Choose valid preview resource settings.",
        );
        d.rules[v.name] = {
          ...v,
          cache,
          storage,
          secret,
          monitoring,
          compute,
          sockets,
          email,
        };
        return result(
          "Preview automation created",
          "New previews use this rule; linked secrets remain explicit references.",
        );
      },
    ),
    action(
      "create-preview",
      "Create preview",
      "Enroll an open pull request, including outside the branch filter.",
      [
        select(
          "pr",
          "Open pull request",
          d.openPrs,
          d.openPrs.includes("42") ? "42" : d.openPrs[0],
        ),
        select(
          "rule",
          "Automation",
          ["default", ...Object.keys(d.rules)],
          "default",
        ),
        select(
          "hostname",
          "Wildcard setup",
          ["pending", "ready", "failed"],
          "pending",
        ),
      ],
      (v) => {
        running();
        ensure(
          d.openPrs.includes(v.pr),
          "Choose an eligible open pull request.",
          409,
        );
        ensure(
          ["pending", "ready", "failed"].includes(v.hostname),
          "Choose a valid hostname outcome.",
        );
        ensure(
          !d.previews.some((p) => p.pr === v.pr),
          "Preview already exists.",
          409,
        );
        const ruleName = v.rule;
        const rule = ruleName === "default" ? d.rule : d.rules[ruleName];
        ensure(rule, "Preview rule not found.", 404);
        d.previews.push({
          pr: v.pr,
          rule: ruleName,
          database: rule.database,
          compute: rule.compute,
          sockets: rule.sockets,
          email: rule.email,
          cache: rule.cache,
          storage: rule.storage,
          secret: rule.secret,
          monitoring: rule.monitoring,
          autoDelete: rule.autoDelete,
          base: `https://pr-${v.pr}.preview.example.test`,
          wildcard: rule.wildcard,
          hostname: rule.wildcard ? v.hostname : "disabled",
        });
        scope.previews = d.previews.length;
        return result(
          "Preview created",
          "Base hostname remains available independently of wildcard setup.",
        );
      },
    ),
    action(
      "set-preview-host",
      "Update wildcard readiness",
      "Record certificate and DNS readiness. The preview must have wildcard HTTPS enabled at creation.",
      [
        select("pr", "Pull request", wildcardPrs),
        select(
          "outcome",
          "Hostname state",
          ["pending", "ready", "failed"],
          "pending",
        ),
      ],
      (v) => {
        const p = d.previews.find((x) => x.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(
          p.wildcard,
          "Wildcard was not enabled when this preview was created.",
          409,
        );
        ensure(
          ["pending", "ready", "failed"].includes(v.outcome),
          "Choose a valid hostname state.",
        );
        p.hostname = v.outcome;
        return result(
          "Hostname state updated",
          `Wildcard setup is ${p.hostname}; the base URL remains available.`,
        );
      },
      {
        disabled:
          noPreviews ||
          (wildcardPrs.length
            ? undefined
            : "No previews were created with wildcard HTTPS enabled."),
      },
    ),
    action(
      "verify-preview-host",
      "Verify preview hostname",
      "Record synthetic HTTPS and tenant routing evidence. Tenant and deeper checks require a ready wildcard hostname.",
      [
        select("pr", "Pull request", previewPrs),
        select("host", "Hostname", ["base", "tenant", "deeper"], "base"),
        select("outcome", "Reachability", ["ready", "failed"], "ready"),
      ],
      (v) => {
        const p = d.previews.find((x) => x.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(
          ["base", "tenant", "deeper"].includes(v.host) &&
            ["ready", "failed"].includes(v.outcome),
          "Choose valid evidence.",
        );
        if (v.host !== "base")
          ensure(
            p.wildcard && p.hostname === "ready",
            "Wildcard hostname is pending or unavailable.",
            409,
          );
        if (v.host === "deeper" && v.outcome === "ready")
          p.review = "Escalate deeper hostname";
        else if (v.host === "tenant")
          p.tenant =
            v.outcome === "ready" ? "HTTPS verified" : "Verification failed";
        else
          p.baseStatus =
            v.outcome === "ready" ? "HTTPS verified" : "Verification failed";
        return result(
          "Preview hostname checked",
          p.review || p.tenant || p.baseStatus,
        );
      },
      { disabled: noPreviews },
    ),
    action(
      "update-preview",
      "Update preview",
      "Simulate a push to an open pull request.",
      [select("pr", "Open pull request", openPreviewPrs)],
      (v) => {
        running();
        const p = d.previews.find((p) => p.pr === v.pr);
        ensure(p, "Preview not found.", 404);
        ensure(d.openPrs.includes(v.pr), "Pull request is closed.", 409);
        p.pushes = (p.pushes || 0) + 1;
        return result(
          "Preview updated",
          `Push ${p.pushes} built for pull request ${p.pr}.`,
        );
      },
      { disabled: noOpenPreviews },
    ),
    action(
      "close-preview",
      "Close preview",
      "Simulate pull request closure and cleanup.",
      [select("pr", "Open pull request", openPreviewPrs)],
      (v) => {
        const i = d.previews.findIndex((p) => p.pr === v.pr);
        ensure(i >= 0, "Preview not found.", 404);
        ensure(d.openPrs.includes(v.pr), "Pull request is closed.", 409);
        const autoDelete = d.previews[i].autoDelete;
        d.openPrs = d.openPrs.filter((pr) => pr !== v.pr);
        if (autoDelete) d.previews.splice(i, 1);
        scope.previews = d.previews.length;
        return result(
          "Pull request closed",
          autoDelete ? "Preview removed." : "Preview retained by policy.",
        );
      },
      { disabled: noOpenPreviews },
    ),
    action(
      "plan-cutover",
      "Plan region cutover",
      "Review parallel deployment and migration prerequisites before moving domains.",
      [
        select(
          "target",
          "Target region",
          ["us-east1", "us-central1"],
          "us-east1",
        ),
        toggle("database", "Database migration verified", false),
        toggle(
          "dependencies",
          "Cache and WebSocket dependencies verified",
          false,
        ),
        toggle("smoke", "Destination smoke test verified", false),
      ],
      (v) => {
        ensure(
          ["us-east1", "us-central1"].includes(v.target),
          "Choose an available region.",
        );
        ensure(
          v.database && v.dependencies && v.smoke,
          "Verify database, dependencies and smoke tests before cutover.",
          409,
        );
        d.cutover = {
          target: v.target,
          source: scope.resource,
          destination: scope.resource.replace(
            `/locations/${scope.region}/`,
            `/locations/${v.target}/`,
          ),
          status: "Ready for review",
        };
        return result(
          "Cutover plan staged",
          "Existing traffic and domains remain in place; schedule cleanup after the rollback window.",
        );
      },
    ),
    action(
      "recover-path",
      "Refresh stored paths",
      "Refresh the selected synthetic store after comparing image working directories.",
      [select("store", "Store", ["cache"], "cache")],
      (v) => {
        ensure(v.store === "cache", "Choose a known store.");
        running();
        d.pathRecovered = true;
        d.storedPaths.cache = "/workspace/storage/cache.php";
        return result(
          "Stored path refreshed",
          "The cache now uses /workspace; subsequent releases can resolve the regenerated path.",
        );
      },
    ),
    action(
      "check-dependency",
      "Check runtime dependency",
      "Inspect synthetic repository package evidence before deployment.",
      [
        select("feature", "Feature", ["enabled", "disabled"], "enabled"),
        select(
          "version",
          "Repository package",
          ["missing", "outdated", "satisfied"],
          "missing",
        ),
      ],
      (v) => {
        ensure(
          ["enabled", "disabled"].includes(v.feature) &&
            ["missing", "outdated", "satisfied"].includes(v.version),
          "Choose valid dependency evidence.",
        );
        return inspect(
          "Dependency check",
          v.feature === "disabled"
            ? "Feature disabled; no dependency needed."
            : v.version === "satisfied"
              ? "Repository dependency is satisfied."
              : `Repository dependency is ${v.version}. Update the package before deploying; this warning does not block release.`,
        );
      },
      { roles: readers, readOnly: true },
    ),
    action(
      "promote-image",
      "Plan image promotion",
      "Review a verified immutable artifact and authorized target.",
      [
        select("revision", "Release", revisions, revisions[0]),
        select(
          "target",
          "Target environment",
          ctx.scopes.filter((s) => s.id !== scope.id).map((s) => s.id),
          ctx.scopes.find((s) => s.id !== scope.id)?.id || "",
        ),
      ],
      (v) => {
        const r = release(v.revision);
        ensure(
          r.status === "Deployed" && r.post === "Succeeded" && r.image,
          "Select a verified image.",
          409,
        );
        const target = ctx.scopes.find(
          (s) => s.id === v.target && s.id !== scope.id,
        );
        ensure(target, "Target is unavailable or outside your access.", 403);
        ensure(
          target.status !== "Stopped",
          "Target environment is stopped.",
          409,
        );
        for (const previous of ctx.org.delivery?.promotions || []) {
          if (
            previous.source === scope.id &&
            previous.target === target.id &&
            previous.status === "Awaiting target deployment"
          )
            previous.status = "Superseded";
        }
        d.promotion = {
          revision: r.revision,
          image: r.image,
          commit: r.commit,
          target: target.id,
          status: "Awaiting target deployment",
        };
        (ctx.org.delivery ??= { promotions: [] }).promotions.push({
          ...d.promotion,
          source: scope.id,
        });
        return result(
          "Promotion staged",
          `Deploy ${r.image} in ${target.environment}, then verify traffic and smoke checks. No target traffic changed.`,
        );
      },
    ),
    action(
      "accept-promotion",
      "Deploy promoted image",
      "Deploy a staged immutable image in this environment.",
      [
        select(
          "source",
          "Source environment",
          ctx.scopes.filter((s) => s.id !== scope.id).map((s) => s.id),
        ),
        select(
          "outcome",
          "Simulated outcome",
          ["success", "queued", "unknown", "failed", "post-failure"],
          "success",
        ),
      ],
      (v) => {
        ensure(
          ctx.scopes.some((s) => s.id === v.source && s.id !== scope.id),
          "Source is outside your access.",
          403,
        );
        const promotions = ctx.org.delivery?.promotions || [];
        const p = promotions.find(
          (x) =>
            x.source === v.source &&
            x.target === scope.id &&
            x.status === "Awaiting target deployment",
        );
        ensure(p, "No staged promotion for this target.", 409);
        const outcome = add(
          "previous",
          v.outcome === "failed" ? "build-failure" : v.outcome || "success",
          p.revision,
          p,
        );
        const r = d.releases[0];
        p.targetRevision = r.revision;
        p.status =
          r.status === "Deployed" &&
          r.post === "Succeeded" &&
          scope.revision === r.revision &&
          state.traffic[r.revision] === 100
            ? "Deployed; smoke checks pending"
            : r.post === "Failed"
              ? "Post-deploy failed"
              : r.status;
        return result(
          p.status === "Deployed; smoke checks pending"
            ? "Promoted image deployed"
            : "Promotion outcome recorded",
          `Target release ${r.revision}: ${p.status}. ${outcome.detail}`,
          {
            status: ["Queued", "Unknown"].includes(r.status)
              ? "pending"
              : "verified",
          },
        );
      },
    ),
    action(
      "promotion-smoke",
      "Record promotion smoke check",
      "Record the result of target smoke checks.",
      [
        select(
          "source",
          "Source environment",
          ctx.scopes.filter((s) => s.id !== scope.id).map((s) => s.id),
        ),
        select("outcome", "Result", ["passed", "failed"], "passed"),
      ],
      (v) => {
        ensure(
          ctx.scopes.some((s) => s.id === v.source),
          "Source is outside your access.",
          403,
        );
        const p = (ctx.org.delivery?.promotions || []).findLast(
          (x) => x.source === v.source && x.target === scope.id,
        );
        ensure(
          p?.status === "Deployed; smoke checks pending",
          "No promotion awaits smoke checks.",
          409,
        );
        ensure(
          ["passed", "failed"].includes(v.outcome),
          "Choose a valid result.",
        );
        const r = d.releases.find((x) => x.revision === p.targetRevision);
        ensure(
          scope.status !== "Stopped" &&
            r &&
            r.status === "Deployed" &&
            r.post === "Succeeded" &&
            r.image === p.image &&
            scope.revision === r.revision &&
            state.traffic[r.revision] === 100,
          "Promoted revision is not currently serving all traffic successfully.",
          409,
        );
        p.status = v.outcome === "passed" ? "Verified" : "Smoke check failed";
        return result("Smoke check recorded", p.status);
      },
    ),
    action(
      "set-dependency",
      "Simulate repository push",
      "Update the fixture repository package state.",
      [
        toggle("feature", "Feature enabled", true),
        select(
          "version",
          "Package status",
          ["missing", "outdated", "satisfied"],
          "missing",
        ),
      ],
      (v) => {
        ensure(
          typeof v.feature === "boolean" &&
            ["missing", "outdated", "satisfied"].includes(v.version),
          "Choose valid repository evidence.",
        );
        d.dependency = { feature: v.feature, version: v.version };
        return result(
          "Repository refreshed",
          "Dependency warning now reflects the latest simulated push.",
        );
      },
    ),
    action(
      "advance-cutover",
      "Advance cutover",
      "Record verified destination progress before changing dependent resources.",
      [
        select(
          "step",
          "Next step",
          ["provision", "migrate", "smoke", "route", "cleanup"],
          "provision",
        ),
        select("outcome", "Simulated result", ["success", "failed"], "success"),
      ],
      (v) => {
        const p = d.cutover;
        ensure(p, "Create a cutover plan first.", 409);
        const transitions = {
          provision: ["Ready for review", "Provisioned"],
          migrate: ["Provisioned", "Data migrated"],
          smoke: ["Data migrated", "Smoke tests passed"],
          route: ["Smoke tests passed", "Traffic moved"],
          cleanup: ["Traffic moved", "Cleanup scheduled"],
        };
        const t = transitions[v.step];
        ensure(
          t && p.status === t[0],
          "Complete earlier cutover steps first.",
          409,
        );
        const outcome = v.outcome;
        ensure(
          ["success", "failed"].includes(outcome),
          "Choose a valid outcome.",
        );
        if (outcome === "failed") {
          p.lastFailure = `${v.step} failed`;
          return result(
            "Cutover step failed",
            `${p.lastFailure}. Source remains serving; retry after resolving the issue.`,
          );
        }
        p.lastFailure = "";
        p.status = t[1];
        return result(
          "Cutover progress recorded",
          `${p.status} in the simulated destination; source remains available through the rollback window.`,
        );
      },
    ),
    action(
      "set-source-access",
      "Simulate source identity",
      "Set the fixture token issuance outcome without accessing a provider.",
      [toggle("available", "Read-only token available", true)],
      (v) => {
        ensure(
          typeof v.available === "boolean",
          "Choose a valid source identity state.",
        );
        d.sourceAccess = v.available;
        return result(
          "Source identity updated",
          v.available
            ? "Read-only token issuance is available."
            : "Future builds will fail explicitly; no broader grant is used.",
        );
      },
    ),
    action(
      "compare-rollback",
      "Compare rollback compatibility",
      "Inspect revision metadata and traffic before routing.",
      [select("revision", "Destination revision", revisions, revisions[0])],
      (v) => {
        const r = release(v.revision);
        return inspect(
          "Rollback compatibility",
          `Destination ${r.revision}; current traffic ${
            Object.entries(scope.status === "Stopped" ? {} : state.traffic)
              .map(([revision, percent]) => `${revision}: ${percent}%`)
              .join(", ") || "none"
          }. Routing does not restore configuration or database state.`,
          {
            sections: [
              section("Compatibility", [
                row("env", {
                  Binding: "Environment variable",
                  Version: r.secret,
                  Resolution: "Revision-pinned",
                  Access: "Check before and after routing",
                }),
                row("mount", {
                  Binding: "Mounted secret",
                  Version: "latest",
                  Resolution: "Runtime resolved",
                  Access: "Check before and after routing",
                }),
                row("schema", {
                  Binding: "Database schema",
                  Version: "Current",
                  Resolution: "Independent",
                  Access: "Operator confirmation required",
                }),
              ]),
            ],
          },
        );
      },
      { roles: readers, readOnly: true },
    ),
    action(
      "configure-pipeline",
      "Configure release steps",
      "Stage ordered build, migration and post-deploy profiles for the next release.",
      [
        select("build", "Build", ["standard", "static"], "standard"),
        select("migration", "Migration", ["required", "none"], "required"),
        select("post", "Post-deploy", ["health-check", "none"], "health-check"),
      ],
      (v) => {
        ensure(
          ["standard", "static"].includes(v.build) &&
            ["required", "none"].includes(v.migration) &&
            ["health-check", "none"].includes(v.post),
          "Choose valid release profiles.",
        );
        d.pipeline = { ...v };
        stageConfig(pipelineChange);
        return result(
          "Pipeline staged",
          "Build runs before migration and traffic; post-deploy runs after traffic.",
        );
      },
    ),
    action(
      "set-pipeline-result",
      "Simulate migration result",
      "Set the required migration outcome for the next simulated deployment.",
      [select("migration", "Migration result", ["passed", "failed"], "passed")],
      (v) => {
        ensure(
          ["passed", "failed"].includes(v.migration),
          "Choose a valid migration result.",
        );
        d.migrationResult = v.migration;
        return result(
          "Migration fixture updated",
          "A failed required migration prevents traffic routing.",
        );
      },
    ),
    action(
      "set-package-eligibility",
      "Simulate package eligibility",
      "Set fixture plan and runtime eligibility for build add-ons.",
      [toggle("eligible", "Package eligible", true)],
      (v) => {
        ensure(
          typeof v.eligible === "boolean",
          "Choose a valid eligibility state.",
        );
        d.packageEligible = v.eligible;
        return result(
          "Package eligibility updated",
          v.eligible
            ? "Fixture plan and runtime support the package."
            : "Package additions are blocked until eligibility is restored.",
        );
      },
    ),
    action(
      "inspect-commit",
      "Inspect commit",
      "Review the source commit associated with a release.",
      [select("revision", "Release", revisions, revisions[0])],
      (v) => {
        const r = release(v.revision);
        return inspect(
          "Commit details",
          `Commit ${r.commit} built for ${r.revision}.`,
          {
            facts: {
              Commit: r.commit,
              Repository: state.source?.repository || "Not configured",
              Branch: r.branch || r.config?.branch || d.appliedConfig.branch,
              Origin: r.origin || "Original release",
            },
            copy: [{ label: "Copy commit ID", text: r.commit }],
          },
        );
      },
      { roles: readers, readOnly: true },
    ),
    action(
      "inspect-release",
      "Inspect release",
      "Show phase and recovery evidence.",
      [
        select("revision", "Release", revisions, revisions[0]),
        select(
          "phase",
          "Phase",
          ["all", "provision", "build", "push", "deploy", "traffic", "post"],
          "all",
          { optional: true },
        ),
      ],
      (v) => {
        const r = release(v.revision);
        const phase = phases(r);
        const detail = inspect(
          "Release details",
          `${r.revision}: build ${r.build}; traffic ${(scope.status === "Stopped" ? 0 : state.traffic[r.revision]) || 0}%; post-deploy ${r.post}; reason ${r.reason || "none"}.`,
          {
            links: [
              go("Open logs", "logs"),
              ...(r.origin
                ? [
                    launch("Inspect origin revision", "inspect-release", {
                      revision: r.origin,
                    }),
                  ]
                : []),
            ],
            sections: [
              section("Deployment phases", [
                row("provision", {
                  Phase: "Provisioning",
                  Status: phase.provision,
                  Evidence: "Synthetic operation",
                }),
                row("build", {
                  Phase: "Build command",
                  Status: phase.build,
                  Evidence: r.artifactPromotion
                    ? "Reviewed artifact reused; no target build"
                    : r.build.includes("warnings")
                      ? "Warnings available in redacted build output"
                      : r.reason || "No warnings",
                }),
                row("push", {
                  Phase: "Push image",
                  Status: phase.push,
                  Evidence: r.artifactPromotion
                    ? "Reviewed artifact reused; no target push"
                    : r.image || "No image",
                }),
                row("deploy", {
                  Phase: "Deploy",
                  Status: phase.deploy,
                  Evidence: r.revision,
                }),
                row("traffic", {
                  Phase: "Routing traffic",
                  Status:
                    scope.status !== "Stopped" && state.traffic[r.revision]
                      ? `${state.traffic[r.revision]}% serving`
                      : "Not serving",
                  Evidence: "Current traffic allocation",
                }),
                row("post", {
                  Phase: "Post-deploy",
                  Status: phase.post,
                  Evidence:
                    r.post === "Failed"
                      ? "Review redacted command logs and hook delivery"
                      : "Synthetic phase output",
                }),
              ]),
            ],
            facts: {
              Revision: r.revision,
              "Redacted output": r.build.includes("warnings")
                ? "Build completed with warnings; no credentials in output."
                : r.reason || "Build and deployment output available.",
              Image: r.image,
              Secrets: r.secret,
              "Working directory": r.path,
            },
          },
        );
        detail.copy = [
          { label: "Copy release ID", text: r.revision },
          {
            label: "Copy redacted logs",
            text: `${r.revision}: build ${r.build}; post-deploy ${r.post}; ${r.reason || "No failure reason reported"}.`,
          },
        ];
        const attempts = (
          ctx.state.integrations?.deployWebhook?.attempts || []
        ).filter((a) => a.revision === r.revision);
        detail.sections.push(
          section(
            "Deployment event deliveries",
            attempts.map((a) =>
              row(a.id, {
                Attempt: a.id,
                Event: a.event,
                Status: a.status,
                Receipt: a.receipt,
              }),
            ),
            { empty: "No delivery attempt recorded for this release." },
          ),
        );
        detail.links.push(go("Deployment webhooks", "deployment-webhooks"));
        if (v.phase && v.phase !== "all") {
          ensure(
            [
              "provision",
              "build",
              "push",
              "deploy",
              "traffic",
              "post",
            ].includes(v.phase),
            "Choose a valid phase.",
          );
          detail.sections[0].rows = detail.sections[0].rows.filter(
            (r) => r.id === v.phase,
          );
        }
        return detail;
      },
      { roles: readers, readOnly: true },
    ),
  ];
  if (!revisions.length)
    for (const a of actions)
      if (
        [
          "redeploy",
          "rollback-traffic",
          "inspect-release",
          "inspect-commit",
          "compare-rollback",
          "promote-image",
          "reconcile-deployment",
        ].includes(a.id)
      )
        a.disabled = "No deployments exist in this environment.";
  if (!ctx.scopes.some((s) => s.id !== scope.id))
    for (const a of actions)
      if (
        ["promote-image", "accept-promotion", "promotion-smoke"].includes(a.id)
      )
        a.disabled = "No other authorized environment is available.";
  if (!d.openPrs.length)
    actions.find((a) => a.id === "create-preview").disabled =
      "No eligible open pull requests.";
  return [
    {
      id: "deployments",
      group: "Delivery",
      title: "Deployments",
      description:
        "Inspect releases, manage deployment settings and preview environments.",
      links: [go("Deployment webhooks", "deployment-webhooks"), go("Redeploy groups", "redeploy-groups")],
      facts: {
        Project: scope.project,
        Region: scope.region,
        Environment: scope.environment,
        Service: scope.resource,
        Status: scope.status,
        "Serving revision": scope.revision,
        "Pending changes": String(state.pending.length),
      },
      sections: [
        section("Runtime dependency", [
          row("repository-dependency", {
            Feature: d.dependency?.feature ? "Enabled" : "Disabled",
            Package: d.dependency?.version || "unknown",
            Guidance: !d.dependency?.feature
              ? "Feature disabled"
              : d.dependency.version === "satisfied"
                ? "Satisfied"
                : "Update the repository package before deploying",
          }),
        ]),
        section(
          "Active and history",
          d.releases.map((r) =>
            row(
              r.revision,
              {
                Revision: r.revision,
                Commit: r.commit,
                Status: r.status,
                Build: r.build,
              },
              {
                status: r.status,
                tone:
                  r.status === "Failed"
                    ? "error"
                    : r.build.includes("warnings")
                      ? "warning"
                      : "neutral",
                links: [
                  launch("Open commit", "inspect-commit", {
                    revision: r.revision,
                  }),
                  launch("Inspect phases", "inspect-release", {
                    revision: r.revision,
                  }),
                  ...(r.build.includes("warnings")
                    ? [
                        launch("Build warnings", "inspect-release", {
                          revision: r.revision,
                          phase: "build",
                        }),
                      ]
                    : []),
                  launch("Redeploy", "redeploy", { revision: r.revision }),
                  launch("Compare rollback", "compare-rollback", {
                    revision: r.revision,
                  }),
                ],
                details: {
                  traffic:
                    scope.status !== "Stopped" && state.traffic[r.revision]
                      ? `${state.traffic[r.revision]}% serving`
                      : "Not serving",
                  postDeploy: r.post,
                  reason: r.reason || "None",
                  origin: r.origin || "Original",
                  trigger: r.trigger || "Manual",
                  image: r.image,
                  secretReferenceVersions: secretMetadata(r.secretReferences),
                  workingDirectory: r.path,
                },
              },
            ),
          ),
        ),
        section(
          "Pending configuration",
          stagedChanges().map((change, i) =>
            row(i, { Change: change.Change, State: "Awaiting deployment" }),
          ),
          { empty: "No pending changes." },
        ),
        section("Source and build", [
          row(
            "source",
            {
              Repository: state.source?.repository || "Not configured",
              Branch: d.config.branch,
              Root: d.config.root,
              Mode: state.source?.mode || "Process",
            },
            {
              details: {
                output: d.config.output || "Application root",
                detectedManifests:
                  state.source?.repository === "notarydash/portal"
                    ? ["apps/web", "apps/admin"]
                    : state.source?.repository === "notarydash/signing"
                      ? ["Repository root"]
                      : state.source?.repository === "examples/plain-html"
                        ? ["Plain HTML at repository root"]
                        : [],
                frameworkDefaults:
                  state.source?.repository === "notarydash/portal"
                    ? "Node 22; static output dist"
                    : state.source?.repository === "notarydash/signing"
                      ? "PHP 8.4; process serving"
                      : state.source?.repository === "examples/plain-html"
                        ? "HTML; static output Application root; Static only"
                        : "Not detected",
                appliedConfig: d.appliedConfig,
                packages: d.config.packages,
                packageAvailability:
                  state.source?.mode === "Static"
                    ? "Build only"
                    : "Build and runtime",
                packageEligibility:
                  d.packageEligible === false
                    ? "Ineligible for fixture runtime or plan"
                    : "Eligible for fixture runtime and plan",
                automatic: d.config.automatic,
                repositoryAccess: "Read-only",
                runtime: state.source?.runtime || "Process",
              },
            },
          ),
        ]),
        section(
          "Deployment events",
          ctx.state.integrations?.deployWebhook
            ? [
                row("webhook", {
                  Endpoint: ctx.state.integrations.deployWebhook.endpointId,
                  Events:
                    (ctx.state.integrations.deployWebhook.events || []).join(
                      ", ",
                    ) || "None",
                  Owner: "Deployment webhooks",
                }),
              ]
            : [],
          {
            empty:
              "No deployment webhook configured. Open Deployment webhooks to configure delivery.",
          },
        ),
        section("Recovery", [
          row("paths", {
            Previous: "/var/www/html",
            Current: "/workspace",
            Compatibility: "Symlink",
            Store: d.pathRecovered
              ? "Cache refreshed"
              : "Stored absolute paths may be stale",
          }),
          ...(d.cutover
            ? [
                row(
                  "cutover",
                  {
                    Target: d.cutover.target,
                    Status: d.cutover.status,
                  },
                  {
                    details: {
                      source: d.cutover.source,
                      destination: d.cutover.destination,
                      lastFailure: d.cutover.lastFailure || "None",
                    },
                  },
                ),
              ]
            : []),
          ...(ctx.org.delivery?.promotions || [])
            .filter((p) => p.source === scope.id || p.target === scope.id)
            .map((p, i) =>
              row(
                `promotion-${i}`,
                {
                  Source: p.source,
                  Target: p.target,
                  Image: p.image,
                  Status: p.status,
                  "Target revision": p.targetRevision || "Not started",
                },
                {
                  details: {
                    sourceRevision: p.revision,
                    evidence:
                      "Artifact handoff; inspect target release for redacted phase logs",
                  },
                },
              ),
            ),
        ]),
        section("Preview automation rules", [
          row("default", {
            Rule: "default",
            Branch: d.rule.branch,
            Database: "new scale-to-zero",
            Wildcard: d.rule.wildcard ? "Enabled" : "Disabled",
          }),
          ...Object.entries(d.rules).map(([id, r]) =>
            row(id, {
              Rule: id,
              Branch: r.branch,
              Database: r.database,
              Wildcard: r.wildcard ? "Enabled" : "Disabled",
            }),
          ),
        ]),
        section(
          "Preview environments",
          d.previews.map((p) =>
            row(
              p.pr,
              {
                PR: p.pr,
                Base: p.base,
                Wildcard: p.wildcard ? "Enabled" : "Disabled",
                Hostname: p.hostname,
              },
              {
                details: {
                  inheritance: "Baseline resources",
                  configuration: "Preview-only configuration",
                  rule: p.rule,
                  database: p.database,
                  compute: p.compute,
                  sockets: p.sockets,
                  email: p.email,
                  secrets: p.secret,
                  cache: p.cache,
                  storage: p.storage,
                  monitoring: p.monitoring,
                  limit: "One hostname level",
                  tenant: p.tenant || "Not checked",
                  baseStatus: p.baseStatus || "Available",
                  review: p.review || "None",
                  pushes: p.pushes || 0,
                },
              },
            ),
          ),
          { empty: "No previews." },
        ),
      ],
      actions,
    },
    redeployGroup(ctx, d),
  ];
}
