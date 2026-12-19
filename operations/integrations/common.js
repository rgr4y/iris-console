import { go, row, section } from "../../server/lab/kit.js";

export const facts = (ctx) => ({
  Organization: ctx.scope.organization,
  Project: ctx.scope.project,
  Region: ctx.scope.region,
  Environment: ctx.scope.environment,
  Resource: ctx.scope.resource,
  "Serving revision": ctx.scope.revision,
});
export function settings(ctx) {
  return (ctx.org.integrations ??= {});
}
export function deploymentSettings(ctx) {
  return (ctx.state.integrations ??= {});
}
export function currentAttachment(ctx, entries) {
  const attachment = entries[ctx.scope.id];
  if (!attachment) return { active: null, staged: null };
  const releases = ctx.state.delivery?.releases ?? [];
  const serving = releases.find(
    (release) =>
      release.revision === ctx.scope.revision && release.status === "Deployed",
  );
  const captured = attachment.captured ?? [];
  const appliedCapture = captured.find((entry) =>
    serving?.pending?.includes(entry.marker),
  );
  if (appliedCapture) {
    attachment.active = appliedCapture.desired;
    if (
      appliedCapture.marker.startsWith("Model gateway") &&
      attachment.active &&
      ctx.state.integrations?.gateway
    )
      ctx.state.integrations.gateway.override = "None";
  }
  attachment.captured = captured.filter((entry) =>
    releases.some(
      (release) =>
        ["Queued", "Building", "Deploying", "Unknown"].includes(
          release.status,
        ) && release.pending?.includes(entry.marker),
    ),
  );
  if (attachment.marker && ctx.state.applied.includes(attachment.marker)) {
    attachment.active = attachment.desired;
    if (
      attachment.marker.startsWith("Model gateway") &&
      attachment.active &&
      ctx.state.integrations?.gateway
    )
      ctx.state.integrations.gateway.override = "None";
    delete attachment.marker;
    delete attachment.desired;
  }
  return {
    active: attachment.active ?? null,
    staged: attachment.marker ? attachment.desired : null,
    pending: Boolean(attachment.marker),
  };
}
export function stageAttachment(ctx, entries, domain, desired) {
  currentAttachment(ctx, entries);
  const attachment = (entries[ctx.scope.id] ??= {});
  if (
    attachment.marker &&
    (ctx.state.delivery?.releases ?? []).some(
      (release) =>
        ["Queued", "Building", "Deploying", "Unknown"].includes(
          release.status,
        ) && release.pending?.includes(attachment.marker),
    )
  )
    (attachment.captured ??= []).push({
      marker: attachment.marker,
      desired: attachment.desired,
    });
  if (attachment.marker)
    ctx.state.pending = ctx.state.pending.filter(
      (item) => item !== attachment.marker,
    );
  attachment.seq = (attachment.seq ?? 0) + 1;
  attachment.marker = domain + " configuration " + attachment.seq;
  attachment.desired = desired;
  ctx.state.pending.push(attachment.marker);
}
export function reconcileAttachments(ctx) {
  const integration = ctx.org.integrations;
  if (integration?.mail) currentAttachment(ctx, integration.mail.attachments);
  if (integration?.gateway)
    currentAttachment(ctx, integration.gateway.attachments);
}
export function scoped(ctx, scope) {
  return ctx.scopes.some(({ id }) => id === scope);
}
function references(attachment, key) {
  return (
    attachment.active?.key === key ||
    attachment.desired?.key === key ||
    attachment.captured?.some((entry) => entry.desired?.key === key)
  );
}
export function inUse(entries, key) {
  return Object.values(entries).some((attachment) =>
    references(attachment, key),
  );
}
export function consumers(ctx, entries, key) {
  return (
    Object.entries(entries)
      .filter(
        ([id, attachment]) => scoped(ctx, id) && references(attachment, key),
      )
      .map(([id]) => id)
      .join(", ") || "None"
  );
}
export function visibleKeys(ctx, entries, keys) {
  return keys.filter(
    (record) =>
      scoped(ctx, record.scope) ||
      Object.entries(entries).some(
        ([id, attachment]) =>
          scoped(ctx, id) && references(attachment, record.id),
      ),
  );
}
export function namedRows(title, entries) {
  return section(
    title,
    entries.map(([id, value, status]) =>
      row(id, { Name: id, Detail: value, State: status }),
    ),
  );
}
export const releaseLink = go("Review deployment", "deployments");
