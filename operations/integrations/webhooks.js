import {
  action,
  admin,
  ensure,
  inspect,
  launch,
  number,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import { deploymentSettings, facts, releaseLink } from "./common.js";

const transport = () =>
  select(
    "response",
    "Fixture receiver response",
    ["Accepted", "Timeout before receipt", "Timeout after receipt", "Rejected"],
    "Accepted",
  );
function endpoint(ctx) {
  return (deploymentSettings(ctx).deployWebhook ??= {
    endpointId: "release-relay",
    events: ["Deployment succeeded", "Deployment failed"],
    generation: 1,
    receiverGeneration: 1,
    attempts: [],
    processed: [],
    next: 0,
  });
}
function attempts(records) {
  return section(
    "Delivery attempts",
    records.map((attempt) =>
      row(
        attempt.id,
        {
          Attempt: attempt.id,
          Event: attempt.event,
          Response: attempt.receipt,
          Generation: String(attempt.generation),
        },
        {
          status: attempt.status,
          links: [
            launch("Retry attempt", "retry-fixture-deploy-webhook", {
              attempt: attempt.id,
            }),
          ],
          details: {
            recorded: attempt.at,
            receiver: "Release relay fixture",
            replay: attempt.replay,
            fixtureRevision: attempt.revision,
          },
        },
      ),
    ),
    { empty: "No deployment deliveries recorded." },
  );
}
function dispatch(ctx, event, mode, prior) {
  const receiver = endpoint(ctx);
  const attempt = {
    id: "attempt-" + ++receiver.next,
    event,
    generation: receiver.generation,
    revision: prior?.revision ?? ctx.scope.revision,
    at: new Date().toISOString(),
    replay: prior?.id ?? null,
  };
  let status = "verified";
  if (receiver.generation !== receiver.receiverGeneration) {
    status = "pending";
    attempt.receipt = "401 signing generation mismatch";
  } else if (mode === "Timeout before receipt") {
    status = "pending";
    attempt.receipt = "Timeout, receipt unobserved";
  } else if (mode === "Rejected") {
    status = "pending";
    attempt.receipt = "422 receiver rejected the event";
  } else {
    const duplicate = receiver.processed.includes(event);
    if (!duplicate) receiver.processed.push(event);
    if (mode === "Timeout after receipt") {
      status = "pending";
      attempt.receipt =
        "Timeout after fixture processing, acknowledgment missing";
    } else {
      attempt.receipt = duplicate
        ? "200 Duplicate event suppressed"
        : "202 Accepted event";
    }
  }
  attempt.status = status === "verified" ? "Acknowledged" : "Unverified";
  receiver.attempts.unshift(attempt);
  receiver.attempts.length = Math.min(50, receiver.attempts.length);
  return result(
    "Attempt recorded",
    status === "verified"
      ? "Read-back confirmed the fixture receiver acknowledgment."
      : "The attempt was recorded. Receiver acknowledgment is unverified.",
    {
      status,
      facts: {
        ...facts(ctx),
        Attempt: attempt.id,
        Event: attempt.event,
        Receipt: attempt.receipt,
      },
      sections: [attempts([attempt])],
    },
  );
}
export function webhooks(ctx) {
  const hook = endpoint(ctx);
  const active =
    Boolean(ctx.scope.deployed) &&
    !["Ready", "Stopped"].includes(ctx.scope.status);
  const ready = (generation) =>
    generation === hook.generation && generation === hook.receiverGeneration;
  const statusProbe = (generation, outcome = "Accepted") => {
    const matched = ready(generation) && outcome === "Accepted";
    return inspect(
      "Webhook fixture handshake",
      matched
        ? "The receiver verified the active signing generation. No release event was created."
        : "The receiver could not verify this signing generation or acknowledge the fixture ping.",
      {
        status: matched ? "inspected" : "failed",
        facts: {
          ...facts(ctx),
          "Signing generation": String(generation),
          Receiver: matched ? "Acknowledged" : "Unverified",
        },
      },
    );
  };
  return {
    id: "deployment-webhooks",
    group: "Integrations",
    title: "Deployment webhooks",
    description:
      "Inspect attempt receipts, retry specific deliveries and synchronize the receiver after a signing rotation.",
    facts: {
      ...facts(ctx),
      Endpoint: "Release relay fixture",
      Events: hook.events.join(", "),
      "Active generation": String(hook.generation),
      "Receiver generation": String(hook.receiverGeneration),
    },
    links: [releaseLink],
    sections: [attempts(hook.attempts)],
    actions: [
      action(
        "set-fixture-deploy-webhook-events",
        "Change event binding",
        "Enable or disable a release event at this environment's fixture receiver.",
        [
          select("event", "Deployment event", [
            "Deployment succeeded",
            "Deployment failed",
          ]),
          select("binding", "Binding", ["Enabled", "Disabled"]),
        ],
        ({ event, binding }) => {
          hook.events = hook.events.filter((name) => name !== event);
          if (binding === "Enabled") hook.events.push(event);
          return result(
            "Event binding updated",
            "Read-back confirmed the event subscription for this endpoint.",
          );
        },
        { roles: admin },
      ),
      action(
        "send-fixture-deploy-webhook",
        "Simulate deployment event",
        "Record a fixture delivery for the current serving release.",
        [
          select("event", "Deployment event", [
            "Deployment succeeded",
            "Deployment failed",
          ]),
          transport(),
        ],
        ({ response, event }) => {
          ensure(
            hook.events.includes(event),
            "This event is not bound to the endpoint.",
            409,
          );
          ensure(active, "A serving deployment is required.", 409);
          return dispatch(
            ctx,
            "release:" +
              ctx.scope.id +
              ":" +
              event +
              ":" +
              ctx.scope.revision +
              ":" +
              ctx.scope.deployed,
            response,
          );
        },
        active ? {} : { disabled: "A serving deployment is required." },
      ),
      action(
        "retry-fixture-deploy-webhook",
        "Retry failed or uncertain delivery",
        "Resend this attempt's event with the active signing generation. The receiver may already have processed it.",
        [
          select(
            "attempt",
            "Attempt",
            hook.attempts.map(({ id, receipt }) => ({
              value: id,
              label: id + " · " + receipt,
            })),
          ),
          transport(),
        ],
        ({ attempt, response }) => {
          const prior = hook.attempts.find(({ id }) => id === attempt);
          ensure(
            prior,
            "Choose an attempt belonging to this environment.",
            403,
          );
          return dispatch(ctx, prior.event, response, prior);
        },
        hook.attempts.length ? {} : { disabled: "No attempts to retry." },
      ),
      action(
        "ping-fixture-deploy-webhook",
        "Test receiver ping",
        "Test the simulated endpoint without creating a release event.",
        [transport()],
        ({ response }) => statusProbe(hook.generation, response),
        { roles: readers, readOnly: true },
      ),
      action(
        "rotate-fixture-webhook-signing",
        "Rotate signing generation",
        "Immediately invalidate the prior signing generation. Test sends may fail until receiver settings are synchronized.",
        [],
        () => {
          hook.generation++;
          return result(
            "Signing generation rotated",
            "The previous generation is invalid. Synchronize the receiver before retrying.",
            {
              facts: {
                ...facts(ctx),
                Active: String(hook.generation),
                Receiver: String(hook.receiverGeneration),
              },
            },
          );
        },
        { roles: admin, destructive: true },
      ),
      action(
        "sync-fixture-webhook-receiver",
        "Synchronize receiver",
        "Update the fixture receiver to trust only the current signing generation.",
        [],
        () => {
          hook.receiverGeneration = hook.generation;
          return result(
            "Receiver synchronized",
            "Read-back confirmed the current signing generation. Verify availability with a test ping.",
          );
        },
        { roles: admin },
      ),
      action(
        "verify-fixture-webhook-generation",
        "Verify signing generation",
        "Check whether the selected generation can authenticate a fixture test.",
        [
          number(
            "generation",
            "Signing generation",
            hook.generation,
            1,
            hook.generation,
          ),
        ],
        ({ generation }) => statusProbe(generation),
        { roles: readers, readOnly: true },
      ),
    ],
  };
}
