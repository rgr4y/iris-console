import {
  action,
  admin,
  ensure,
  go,
  inspect,
  manage,
  now,
  number,
  readers,
  result,
  row,
  section,
  select,
  text,
  toggle,
} from "../../server/lab/kit.js";
const pathValue = (value) =>
  ensure(
    /^\/[a-zA-Z0-9_./-]*\*?$/.test(value) &&
      !value.includes("..") &&
      !value.includes("//"),
    "Use an absolute path with at most one trailing wildcard.",
  );
export function edgeView(ctx, n, o) {
  const config = (n.edge ??= {
    cache: { bypass: true, automatic: true, vary: "Accept-Encoding" },
    response: {
      frames: "Same origin",
      mime: true,
      crawlers: "Allow",
      hsts: 0,
      subdomains: false,
      preload: false,
      markdown: false,
    },
    firewall: {
      blocked: "/internal",
      integrity: true,
      challenge: false,
      limit: 60,
      response: "429",
      trigger: "IP address",
      bot: false,
    },
    counts: { Allowed: 0, Blocked: 0, Challenged: 0, "Rate limited": 0 },
    generation: 0,
  });
  const { cache, response, firewall, counts } = config;
  const routes = o.routes.filter(
    (r) => r.scope === ctx.scope.id && r.tls === "Ready",
  );
  const cacheFacts = () => ({
    Mode: cache.bypass ? "Bypassed" : "Enabled",
    Vary: cache.vary,
    "Purge on deploy": !cache.automatic
      ? "Off"
      : cache.bypass
        ? "Saved · bypassed"
        : "On",
  });
  const controls = Object.entries({
    Cache: cache,
    Response: response,
    Firewall: firewall,
  }).map(([name, obj]) =>
    row(
      name,
      { Policy: name, Scope: ctx.scope.environment, Owner: "Edge" },
      { details: obj },
    ),
  );
  return {
    id: "edge",
    group: "Network",
    title: "Edge policies",
    description:
      "Check which rules affect this environment and simulate individual requests.",
    facts: cacheFacts(),
    sections: [
      section("Configured policies", controls),
      section(
        "Rule counters",
        Object.entries(counts).map(([name, num]) =>
          row(name, { Decision: name, Requests: String(num) }),
        ),
      ),
      section("Dedicated zone", [
        row(
          "dedicated",
          {
            Access: config.dedicated
              ? "Configured"
              : "Eligible with dedicated plan",
            Delegation: o.zone?.authority || "Unknown",
            Resolver: o.zone?.observation || "Unknown",
          },
          {
            status:
              config.dedicated && o.zone?.safe
                ? "Healthy"
                : "Review nameservers",
            tone: config.dedicated && o.zone?.safe ? "success" : "warning",
          },
        ),
      ]),
      section(
        "Cache operations",
        config.purge
          ? [
              row(
                "purge",
                {
                  Hostname: config.purge.host,
                  Path: config.purge.path,
                  Submitted: config.purge.time,
                },
                { status: config.purge.status },
              ),
            ]
          : [],
        { empty: "No invalidations submitted." },
      ),
    ],
    actions: [
      action(
        "edge-cache",
        "Cache policy",
        "Keep bypass and automatic invalidation as separate preferences.",
        [
          toggle("bypass", "Bypass cache", cache.bypass),
          toggle("automatic", "Purge after deploy", cache.automatic),
          select(
            "vary",
            "Vary header",
            ["Accept-Encoding", "Accept", "Origin", "None"],
            cache.vary,
          ),
        ],
        (v) => {
          Object.assign(cache, v);
          return result(
            "Cache policy checked",
            "Responses with cookies, no-store or credentials bypass this fixture cache.",
            { facts: cacheFacts() },
          );
        },
      ),
      action(
        "edge-response",
        "Response rules",
        "Review frame policy, crawler instructions and content negotiation independently of application headers.",
        [
          select(
            "frames",
            "Frame policy",
            ["Same origin", "Deny", "Application default"],
            response.frames,
          ),
          toggle("mime", "Prevent MIME sniffing", response.mime),
          select(
            "crawlers",
            "Crawlers",
            ["Allow", "No index", "Application default"],
            response.crawlers,
          ),
          number("hsts", "HSTS max age in seconds", response.hsts, 0, 63072000),
          toggle("subdomains", "Include subdomains", response.subdomains),
          toggle("preload", "Preload directive", response.preload),
          toggle(
            "markdown",
            "Support Markdown Accept header",
            response.markdown,
          ),
        ],
        (v) => {
          ensure(
            !v.preload || (v.hsts >= 31536000 && v.subdomains),
            "Use at least one year and include subdomains before adding preload.",
          );
          ensure(
            !v.subdomains || v.hsts > 0,
            "Set a positive HSTS lifetime first.",
          );
          Object.assign(response, v);
          return result(
            "Response policy verified",
            "No browser preload listing was requested.",
            {
              facts: {
                Frames: v.frames,
                Crawlers: v.crawlers,
                "HSTS seconds": String(v.hsts),
                Representations: v.markdown ? "HTML and Markdown" : "HTML",
              },
            },
          );
        },
        {
          roles: admin,
          preview: (v) => ({
            warnings: v.hsts
              ? [
                  "Browsers can retain HTTPS requirements beyond a rollback." +
                    (v.subdomains ? " All descendant hosts are affected." : ""),
                ]
              : [],
          }),
        },
      ),
      action(
        "edge-firewall",
        "Traffic protection",
        "Evaluate path blocking, browser checks, bot protection and burst limits in that order.",
        [
          text("blocked", "Blocked path prefix", firewall.blocked),
          toggle("integrity", "Browser integrity check", firewall.integrity),
          toggle("bot", "Block automated clients", firewall.bot),
          toggle("challenge", "Challenge browser requests", firewall.challenge),
          select(
            "trigger",
            "Rate limit key",
            ["IP address", "Client identity"],
            firewall.trigger,
          ),
          number("limit", "Requests per minute", firewall.limit, 1, 5000),
          select(
            "response",
            "Limit response",
            ["429", "403", "Challenge"],
            firewall.response,
          ),
        ],
        (v) => {
          pathValue(v.blocked);
          ensure(Number.isInteger(v.limit), "Use an integer threshold.");
          Object.assign(firewall, v);
          return result(
            "Firewall rules saved",
            "Use a sample request to check the effective decision.",
            {
              facts: {
                Blocked: v.blocked,
                Threshold: v.limit + " per " + v.trigger,
                Response: v.response,
              },
            },
          );
        },
        {
          preview: (v) => ({
            warnings:
              v.challenge || v.blocked === "/"
                ? [
                    "API clients may be denied or challenged. Verify login and health routes.",
                  ]
                : [],
          }),
        },
      ),
      action(
        "edge-request",
        "Test request",
        "Run an isolated request through saved policies and record its decision.",
        [
          text("path", "Path", "/assets/main.css"),
          select("request", "Response or client", [
            "Static asset",
            "Authenticated",
            "Sets cookie",
            "Expired",
            "No store",
            "Markdown",
            "Bot",
            "Invalid browser",
            "Not found",
          ]),
          number("requests", "Requests in one minute", 1, 1, 10000),
        ],
        (v) => {
          pathValue(v.path);
          const type = v.request;
          const decision =
            v.path.startsWith(firewall.blocked.replace(/\*$/, "")) ||
            (firewall.integrity && type === "Invalid browser") ||
            (firewall.bot && type === "Bot")
              ? "Blocked"
              : v.requests > firewall.limit
                ? "Rate limited"
                : firewall.challenge
                  ? "Challenged"
                  : "Allowed";
          counts[decision]++;
          const cacheable =
            !cache.bypass &&
            decision === "Allowed" &&
            /\.(css|js|png|svg|jpg)$/.test(v.path) &&
            !["Authenticated", "Sets cookie", "No store", "Markdown"].includes(
              type,
            );
          const markdown = type === "Markdown" && response.markdown;
          return result(
            "Request evaluated",
            "Only the synthetic rule counters changed.",
            {
              facts: {
                Decision: decision,
                Response:
                  decision === "Rate limited"
                    ? firewall.response
                    : decision === "Allowed"
                      ? type === "Not found"
                        ? "404"
                        : "200"
                      : decision === "Blocked"
                        ? "403"
                        : "Challenge",
                Cache: cacheable
                  ? type === "Expired"
                    ? "Expired"
                    : "Hit"
                  : "Bypassed",
                Type: markdown ? "text/markdown" : "Origin response",
                Vary: markdown ? "Accept" : cache.vary,
                "TTL source": !cacheable
                  ? "None"
                  : type === "Not found"
                    ? "Status fallback"
                    : "Origin expiry",
                "Frame policy": response.frames,
                Counter: String(counts[decision]),
              },
            },
          );
        },
      ),
      action(
        "edge-purge",
        "Purge cache",
        "Invalidate the reviewed hostname and path on the simulated load balancer.",
        [
          select(
            "host",
            "Hostname",
            routes.map((r) => r.host),
          ),
          text("path", "Path pattern", "/assets/*"),
        ],
        (v) => {
          pathValue(v.path);
          ensure(
            config.purge?.status !== "Submitted",
            "Verify the current invalidation first.",
            409,
          );
          config.purge = { ...v, time: now(), status: "Submitted" };
          return result(
            "Invalidation submitted",
            "Check freshness before treating this change as complete.",
            { status: "pending", facts: { Hostname: v.host, Pattern: v.path } },
          );
        },
        {
          destructive: true,
          disabled: routes.length
            ? undefined
            : "Connect a healthy hostname first.",
          preview: (v) => ({
            target: v.host + v.path,
            warnings: [
              v.path === "/*"
                ? "Every cached path on this host is affected."
                : "Other paths and hosts are unchanged.",
            ],
          }),
        },
      ),
      action(
        "edge-freshness",
        "Check freshness",
        "Compare the cached generation with the origin for the last invalidation.",
        [select("response", "Read-back", ["Fresh", "Stale"])],
        (v) => {
          ensure(
            config.purge?.status === "Submitted",
            "Submit a purge first.",
            409,
          );
          if (v.response === "Stale")
            return result("Still stale", "Recheck after cache propagation.", {
              status: "pending",
            });
          config.purge.status = "Verified";
          config.generation++;
          return result(
            "Fresh representation verified",
            config.purge.host + config.purge.path,
            { facts: { Generation: String(config.generation) } },
          );
        },
        {
          disabled:
            config.purge?.status === "Submitted"
              ? undefined
              : "No pending invalidation.",
        },
      ),
      action(
        "zone-dedicated",
        "Dedicated zone",
        "Apply the reviewed policy set only after delegation and entitlement are verified.",
        [
          toggle("eligible", "Dedicated plan available"),
          toggle("enabled", "Attach dedicated zone", true),
        ],
        (v) => {
          ensure(v.eligible, "Dedicated edge entitlement is unavailable.", 403);
          ensure(
            !v.enabled || o.zone?.safe,
            "Verify nameserver convergence under DNS records first.",
            409,
          );
          config.dedicated = v.enabled;
          return result(
            "Zone association checked",
            v.enabled
              ? "Dedicated rules active. Check rule counters with a sample request."
              : "Using shared edge rules.",
          );
        },
        { roles: admin },
      ),
    ],
    links: [go("Check hostnames", "domains"), go("Review delegation", "dns")],
  };
}
