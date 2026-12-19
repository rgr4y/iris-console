import {
  action,
  admin,
  ensure,
  inspect,
  manage,
  readers,
  result,
  row,
  section,
  select,
} from "../../server/lab/kit.js";
import {
  consumers,
  currentAttachment,
  deploymentSettings,
  facts,
  releaseLink,
  settings,
  stageAttachment,
  scoped,
  visibleKeys,
} from "./common.js";

const domains = ["notify.example.invalid", "updates.example.invalid"];
const records = ["SPF", "DKIM", "Return path"];
const variables = [
  "MAIL_FROM_ADDRESS",
  "MAIL_FROM_NAME",
  "TRANSACTIONAL_MAIL_KEY",
];
const deliveryStates = ["Received", "Deferred", "Rejected", "No receipt"];
const data = (ctx) =>
  (settings(ctx).mail ??= {
    connected: false,
    domains: {},
    keys: [],
    attachments: {},
    next: 0,
  });
function domainState(domain) {
  return records.every((record) => domain?.[record] === "Verified");
}
const domainField = (available = domains) =>
  select("domain", "Sender domain", available);
export function email(ctx) {
  const mail = data(ctx);
  const environment = (deploymentSettings(ctx).mail ??= {
    override: "None",
    receipts: [],
    next: 0,
  });
  const attachment = () => currentAttachment(ctx, mail.attachments);
  const configured = attachment();
  const applicationSender = ctx.scope.app + " notifications";
  const visible = () => visibleKeys(ctx, mail.attachments, mail.keys);
  const registration = (mail.domainScopes ??= {});
  const canReadDomain = (domain) =>
    scoped(ctx, registration[domain]) ||
    Object.entries(mail.attachments).some(
      ([id, attachment]) =>
        scoped(ctx, id) &&
        (attachment.active?.domain === domain ||
          attachment.desired?.domain === domain ||
          attachment.captured?.some(
            (entry) => entry.desired?.domain === domain,
          )),
    );
  const registeredDomains = () =>
    Object.keys(mail.domains).filter(canReadDomain);
  const verification = section(
    "Sender domains",
    Object.entries(mail.domains)
      .filter(([domain]) => canReadDomain(domain))
      .flatMap(([domain, recordStates]) =>
        records.map((record) =>
          row(
            domain + "-" + record,
            {
              Domain: domain,
              Record: record,
              Name: {
                SPF: domain,
                DKIM: "fixture._domainkey." + domain,
                "Return path": "bounce." + domain,
              }[record],
              Value: {
                SPF: "v=spf1 include:fixture-mail.example.invalid -all",
                DKIM: "fixture-confirmation.example.invalid",
                "Return path": "bounce-fixture.example.invalid",
              }[record],
            },
            { status: recordStates[record] ?? "Pending" },
          ),
        ),
      ),
    { empty: "No fixture sender domain registered." },
  );
  function summary() {
    const { active, staged, pending } = attachment();
    return {
      ...facts(ctx),
      Provider: "Transactional mail fixture",
      Connection: mail.connected ? "Connected" : "Disconnected",
      Sender: active?.sender ?? "None",
      "Sender name": active?.name ?? "None",
      "Effective key":
        environment.override !== "None"
          ? environment.override + " (manual)"
          : (active?.key ?? "None"),
      "Staged key": pending ? (staged?.key ?? "Detach on deployment") : "None",
      "Staged sender": staged?.sender ?? "None",
      "Staged sender name": staged?.name ?? "None",
      Consumers: active?.key
        ? consumers(ctx, mail.attachments, active.key)
        : "None",
      "Injected variable names": variables.join(", "),
      Precedence:
        environment.override !== "None"
          ? "Manual TRANSACTIONAL_MAIL_KEY overrides injected key"
          : "Injected key",
    };
  }
  const receipts = () =>
    section(
      "Sandbox delivery receipts",
      environment.receipts.map((event) =>
        row(
          event.id,
          {
            Receipt: event.id,
            Revision: event.revision,
            Key: event.key,
            Result: event.response,
          },
          { details: { timestamp: event.at, sink: "Local fixture inbox" } },
        ),
      ),
      { empty: "No fixture delivery tested." },
    );
  const connect = action(
    "connect-fixture-mail-provider",
    "Set mail provider connection",
    "Review the simulated provider's organization-wide sender and key management access.",
    [
      select(
        "connection",
        "Provider",
        ["Disconnected", "Connected"],
        mail.connected ? "Connected" : "Disconnected",
      ),
    ],
    ({ connection }) => {
      mail.connected = connection === "Connected";
      return result(
        "Provider connection updated",
        mail.connected
          ? "Read-back confirmed the organization fixture connection."
          : "Existing attachments remain recorded, but the disconnected organization cannot deliver.",
        { facts: summary() },
      );
    },
    {
      roles: admin,
      preview: () => ({
        target: ctx.scope.organization,
        summary:
          "The fixture would require provider access to manage sender domains and key metadata.",
      }),
    },
  );
  return {
    id: "transactional-email",
    group: "Integrations",
    title: "Transactional email",
    description:
      "Verify sender DNS, stage environment attachment, and confirm the effective sender with a fixture receipt.",
    facts: summary(),
    sections: [
      verification,
      section(
        "Key metadata",
        visible().map((entry) =>
          row(entry.id, {
            Key: entry.id,
            Provider: "Transactional mail fixture",
            Consumers: consumers(ctx, mail.attachments, entry.id),
          }),
        ),
        { empty: "No fixture key identity stored." },
      ),
      receipts(),
    ],
    links: [releaseLink],
    actions: [
      connect,
      action(
        "register-fixture-sender-domain",
        "Register sender domain",
        "Request sandbox DNS challenges for one sender domain.",
        [domainField()],
        ({ domain }) => {
          ensure(
            mail.connected,
            "Connect the organization mail fixture first.",
            409,
          );
          ensure(
            !mail.domains[domain] || canReadDomain(domain),
            "This domain is unavailable in the allowed environments.",
            403,
          );
          mail.domains[domain] ??= {};
          registration[domain] ??= ctx.scope.id;
          return result(
            "Sender domain registered",
            "DNS verification is pending for each required record.",
            { status: "pending" },
          );
        },
        { roles: admin },
      ),
      action(
        "verify-fixture-sender-dns",
        "Verify sender DNS record",
        "Record the fixture response for one DNS challenge. Review and retry failed records separately.",
        [
          domainField(registeredDomains()),
          select("record", "DNS record", records),
          select("response", "Fixture DNS result", [
            "Correct",
            "Missing",
            "Wrong value",
            "Propagation pending",
          ]),
        ],
        ({ domain, record, response }) => {
          ensure(
            mail.connected && canReadDomain(domain) && mail.domains[domain],
            "Connect and register this sender domain first.",
            409,
          );
          mail.domains[domain][record] =
            response === "Correct" ? "Verified" : response;
          const verified = domainState(mail.domains[domain]);
          return result(
            verified ? "Sender domain verified" : "DNS verification incomplete",
            verified
              ? "Read-back verified SPF, DKIM and the return path."
              : "Retry only pending or incorrect fixture records.",
            {
              status: verified ? "verified" : "pending",
              facts: {
                Domain: domain,
                Record: record,
                State: mail.domains[domain][record],
              },
            },
          );
        },
        {
          roles: admin,
          ...(registeredDomains().length
            ? {}
            : { disabled: "Register a sender domain first." }),
        },
      ),
      action(
        "stage-fixture-email-sender",
        "Stage sender attachment",
        "Stage a verified sender and new or existing key identity until deployment.",
        [
          domainField(registeredDomains()),
          select("sender", "Sender local part", ["notices", "support"]),
          select("name", "Sender name", [applicationSender, "Operations"]),
          select("key", "Sending key", [
            { value: "new", label: "Issue new fixture key identity" },
            ...visible().map(({ id }) => ({
              value: id,
              label: id + " · " + consumers(ctx, mail.attachments, id),
            })),
          ]),
        ],
        ({ domain, sender, name, key }) => {
          ensure(
            mail.connected,
            "The organization mail provider is disconnected.",
            409,
          );
          ensure(
            canReadDomain(domain) && domainState(mail.domains[domain]),
            "All sender DNS records must verify before attachment.",
            409,
          );
          if (key === "new") {
            ensure(
              mail.keys.length < 24,
              "Fixture provider key inventory limit reached.",
              409,
            );
            key = "sender-key-" + ++mail.next;
            mail.keys.push({ id: key, scope: ctx.scope.id });
          }
          ensure(
            visible().some(({ id }) => id === key),
            "This key is outside the allowed environment scope.",
            403,
          );
          stageAttachment(ctx, mail.attachments, "Email sender", {
            sender: sender + "@" + domain,
            name,
            domain,
            key,
          });
          return result(
            "Sender attachment staged",
            "The serving revision is unchanged until a deployment applies the pending configuration.",
            {
              status: "pending",
              facts: summary(),
              links: [releaseLink],
            },
          );
        },
        {
          roles: manage,
          ...(registeredDomains().length
            ? {}
            : { disabled: "Register and verify a sender domain first." }),
        },
      ),
      action(
        "stage-fixture-email-detach",
        "Stage sender detach",
        "Detach this environment after deployment without revoking the shared key.",
        [],
        () => {
          ensure(
            configured.active || configured.pending,
            "No sender attachment is configured here.",
            409,
          );
          stageAttachment(ctx, mail.attachments, "Email sender", null);
          return result(
            "Sender detach staged",
            "Other environments retain their attachments and key identities.",
            {
              status: "pending",
              facts: summary(),
              links: [releaseLink],
            },
          );
        },
        {
          roles: manage,
          destructive: true,
          ...(configured.active || configured.pending
            ? {}
            : { disabled: "No sender is attached." }),
        },
      ),
      action(
        "set-fixture-email-variable-override",
        "Set manual variable fixture",
        "Model a manually configured key identity that takes precedence over the injected sender key.",
        [
          select(
            "identity",
            "Manual key identity",
            ["None", "external-fixture-key"],
            environment.override,
          ),
        ],
        ({ identity }) => {
          environment.override = identity;
          return result(
            "Variable precedence updated",
            "Read-back confirmed which key identity takes precedence.",
            { facts: summary() },
          );
        },
        { roles: admin },
      ),
      action(
        "test-fixture-email-delivery",
        "Test sender delivery",
        "Send a synthetic event only to the local fixture inbox and query for its receipt.",
        [select("response", "Fixture inbox response", deliveryStates)],
        ({ response }) => {
          const active = attachment().active;
          ensure(
            mail.connected && active && ctx.scope.deployed,
            "Deploy a sender attachment while the organization mail provider is connected.",
            409,
          );
          ensure(
            domainState(mail.domains[active.domain]),
            "The active sender domain no longer verifies.",
            409,
          );
          const key =
            environment.override === "None" ? active.key : environment.override;
          const receipt = {
            id: "mail-receipt-" + ++environment.next,
            revision: ctx.scope.revision,
            key,
            response:
              key === "external-fixture-key" ? "Rejected manual key" : response,
            at: new Date().toISOString(),
          };
          environment.receipts.unshift(receipt);
          environment.receipts.length = Math.min(
            environment.receipts.length,
            24,
          );
          return result(
            "Fixture delivery recorded",
            receipt.response === "Received"
              ? "The local fixture inbox independently returned the receipt."
              : "No successful fixture inbox receipt was verified.",
            {
              status: receipt.response === "Received" ? "verified" : "pending",
              facts: {
                ...summary(),
                Receipt: receipt.id,
                Response: receipt.response,
              },
              sections: [receipts()],
            },
          );
        },
        { roles: manage },
      ),
      action(
        "inspect-fixture-email-route",
        "Inspect effective sender",
        "Show the sender and key identity at the serving revision.",
        [],
        () =>
          inspect(
            "Effective sender",
            "Only the key identity is shown. Delivery receipts are listed separately.",
            { facts: summary(), sections: [receipts()] },
          ),
        { roles: readers, readOnly: true },
      ),
    ],
  };
}
