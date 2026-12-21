# Developing Iris

One checkout owns the browser, loopback server, contract types, and tooling. Run commands at the repository root. Keep active edits in one registered scope per claim. No agent may approve its own work.

## What belongs where

| Agent scope | Files | Responsibility |
| --- | --- | --- |
| `nuxt-runtime` | `server/`, `shared/`, root package, lock, Nuxt and TypeScript configuration | Loopback listener, Nitro routes, policy, provider shapes, and shared contracts |
| `ui-feedback` | `app/` | The entire Nuxt client, including views, theme, API normalization, motion, and sounds |
| `ui-standards` | `scripts/`, README, ignore rules, this guide, acceptance guide, GCP handoff | Component lookup and enforcement, local acceptance tooling, agent instructions |
| `queue` | `queue/`, checkout skills in `.agents/skills/`, `.agents/plugins/marketplace.json`, `docs/agents.md` | SQLite claims, Notion reconciliation, review procedure, and the Codex plugin |
| `logo-design` | `docs/logos/` | Original Iris identity explorations |
| `browser-tests` | `tests/` | Node and browser tests and isolated server harness |

`scripts/review.py` defines the exact groups. New files inside a group automatically change its digest. Register additional source roots before using them. A single scope per story prevents two agents from changing shared files at the same time. Coordinate dependent stories before work begins. For separate checkouts use the same primary queue database. Independent clones cannot arbitrate locks for one another.

## Reach for these skills first

| Skill | Use |
| --- | --- |
| [`$iris-nuxt-ui`](../.agents/skills/iris-nuxt-ui/SKILL.md) | Every interface change. Find the existing component before editing. |
| [`$iris-enqueue`](../queue/plugin/skills/iris-enqueue/SKILL.md) | Import approved briefs in a standalone queue. For the shared Iris backlog use [Notion sync](agents.md#coordinator). |
| [`$iris-claim`](../queue/plugin/skills/iris-claim/SKILL.md) | Claim an eligible story, report progress, or resume a stale task. |
| [`$iris-review`](../queue/plugin/skills/iris-review/SKILL.md) | Fresh-context acceptance, rejection and verification. |
| [`$iris-fixtures`](../.agents/skills/iris-fixtures/SKILL.md) | Model a resource, extend the API, or test permission ceilings. |
| [`$iris-feedback`](../.agents/skills/iris-feedback/SKILL.md) | Motion, sound, accessibility preferences, and failure behavior. |

Skill names and descriptions live in the repository's [Codex skill discovery path](https://developers.openai.com/codex/skills/). In an existing session, open the linked instructions directly if the skill list has not refreshed.

## Client map

- `app/app.vue` supplies `UApp` and the Nuxt page outlet. `app/pages/index.vue` composes the dashboard and preserves existing hash links. `useWorkspaceNav` determines which destinations an actor can see.
- `useConsoleSession` owns identity changes, refresh, session expiry and submissions. `app/utils/consoleApi.ts` normalizes the filtered provider responses. `shared/console.ts` contains the public contract.
- Use `StackBoard` and its existing `USlideover` for resource inspection. Use `ActionReview` for a consequential operation. Extend `Operations`, `Releases`, `Monitoring`, `Audit` and `Access` for their respective workflows. Keep screens independent of provider credentials.
- `app/app.config.ts` and `app/main.css` are the supplied Nuxt theme exports. `app/theme.css` contains local fonts, accessibility refinements, and motion. Preserve the Manrope typeface, Heroicons, mauve neutrals, violet primary and fuchsia secondary. Bundle icons through `nuxt.config.ts`.
- Run `pnpm ui:find dialog` to locate `UModal`, its installed prop types, official documentation and the shared review dialog. The same command finds controls for tables, drawers, form fields and charts. `pnpm ui:check` parses Vue and TypeScript source. Reviewers still check for visual imitations and inappropriate use of primitives.

## Verification and handoff

1. Use the [Notion queue procedure](agents.md) and confirm the scope. Take over only through a valid new claim. Report every 10–15 minutes. Worker and review claims expire at 30 minutes without a report.
2. Write a failing test for the behavior. Work on disposable fixtures and use role-based Playwright locators. Coordinate access to the single build directory and test ports. Run `pnpm check` before handing off integrated changes. This checks types, UI primitives, the production build, story coverage, isolated default actions, Node and browser tests, the Python queue tests and a Chromium mobile sweep.
3. Finish with the current scope digest. A different agent in fresh context inspects the changes, repeats checks independently and approves or rejects the exact digest. Record the accepted task through the queue. A change to a reviewed file invalidates that scope. Use a new story for subsequent edits to a completed scope.
4. Run `pnpm verify`. It repeats the checks and verifies local records in [docs/reviews](reviews). Review identities and fresh context rely on the coordinator. No branch protection or automatic deployment is configured.
5. Update Notion with the result and leave acceptance to the owner. Capture screenshots only from disposable fixtures. Never put credentials, session data, or a live operator's account into a public artifact.

## First interaction

The signed-in Google identity grants no Cloud permissions. Sandbox roles are simulated, and consequential changes require review before applying. Choose **Open sandbox** to begin; **Open QA as Admin** is the separate test mode.

- A new user chooses a role, then an **Environment** (use **Filter environments** if needed). Start with current status and the compact connected stack. Open a card or **Details** for a readable summary.
- For daily operations, use the permission-filtered **Quick actions** to view logs, jobs, deployments or compute. **Application setup** is separate. New resource forms start with the existing defaults.
- A developer can turn on **Show specifications** and open **Resource JSON** from the summary to inspect the formatted response. A frequent operator can use **Find a resource** to jump to a destination. Confirm the role and environment before reviewing an action.

## Optional sandbox walkthrough

Use **Open sandbox → Admin → NotaryDash / Development**. Every change here stays in this browser session's sandbox. Use the separate QA console for the secret editor. The checks below require no Google job or provider action.

| Where | Try | Look for |
| --- | --- | --- |
| Deployments | Simulate pull request 64 on `feature/invoices` with failed setup, then retry. Repeat the original event and close the PR. | The [new preview](automatic-preview-390.png) has a scoped test host. Replaying the event creates no duplicate. Close follows the captured policy. |
| New application → Deployments | Import `notarydash/portal` with `apps/web`, Node 22, Static and `dist`. Deploy once. Stage `not-built-anywhere` as the output, deploy, then correct it to `dist`. | Review flags the missing output. The [failed release](build-rejected-390.png) keeps the old revision serving and the edit pending. Only a valid build moves traffic. |
| Deployments | Stage `image-tools`, turn off package eligibility, then review the pending change. Restore eligibility and deploy. Simulate a satisfied dependency push in Development and inspect Production. | The package blocks deployment while the original revision stays active. Retrying works once eligible. The dependency check changes only in Development. |
| Deployments | Inspect the previous and serving releases. Compare their working directories, refresh the cache and deploy. Inspect the old revision again. | The [new revision](cache-recovery-390.png) reads the refreshed cache under `/workspace`. Uploads retain the old path. Earlier evidence stays intact. |
| Managed queues | Add a FIFO queue to `background` and reconcile it. | The active Horizon receiver takes the queue with zero waiting messages. An incompatible pool cannot report ready. |
| Schedules | Set temporary web capacity for tomorrow at 09:00 UTC for 60 minutes. Advance the sandbox clock to 09:30, then 10:00 UTC. | The temporary policy wins at 09:30 and the baseline returns at 10:00. |
| New application → Web service | Import `examples/statamic` as a PHP 8.4 process. Stage one minimum and maximum replica and full static caching. Deploy, sample the public page twice and publish fixture content. | The first request misses, the second hits, and publishing causes a fresh miss. Form submissions remain dynamic. |
| Resource metrics | Inspect the Invoice queue worker over 24 hours. Expand the chart and press Escape. Repeat with Zero requests or Denied. | The [phone](metrics-expanded-390.png) and [desktop](metrics-expanded-1440.png) views retain the same worker, range and samples. Escape returns focus. Missing samples never appear as zero traffic. |
| QA console → Inventory | Edit synthetic text, undo and redo, then review a new secret version. | Unchanged line endings survive. An ambiguous edit blocks creation until corrected. The review lists numeric pins and hides the payload. |

Rebuild before running `node --test tests/milestone-browser.test.js`. Set `IRIS_MILESTONE_SCREENSHOTS=1` to refresh the fixture images. The [full acceptance guide](acceptance.md) lists provider checks separately.

## Sandbox mail

**Test sender delivery** produces a simulated receipt. The HTTP server has no Mailtrap credential or send path. When preparing a separately authorized sandbox test, run `pnpm mail:check` on the Mac. It checks private, ignored `.env.mail` and `.env.mail.cli` files locally for the sandbox SMTP sample and API sample. Treat these files as data. Never source the snippets or copy their contents to the client, screenshots, task reports or logs. The check cannot authenticate credentials, prove inbox ownership or confirm delivery. See the [Mailtrap sandbox API](https://docs.mailtrap.io/email-sandbox/setup/sandbox-api-integration) before connecting a separate test transport.

## Sandbox modules

The authenticated console never assumes an IAM grant. **Open sandbox** enters an explicit exercise with isolated resources. Each signed-in browser session has its own server-side world. The four training roles describe simulated authority only. The optional local IAM adapter is separate.

Every direct child of `operations/` is a registered scope. Use `ops-workspace`, `ops-delivery`, `ops-runtime`, `ops-observability`, `ops-network`, `ops-data`, `ops-governance`, `ops-integrations` or `ops-validation` for the corresponding directory. Each directory owns its ES modules, test files and `coverage.json` mapping the original AUD stories to a view, an exercise and remaining production checks. Do not edit another group's files while working on a domain. The core registry, permission checks and portable contract belong to nuxt-runtime.

Modules expose a function returning scoped views. Read `shared/lab.ts`, `server/lab/kit.js` and `server/lab/engine.js` before extending them. Keep fixtures inside `ctx.state` for one environment or `ctx.org` for the selected project. Use one subkey per module. Never include credentials in a snapshot, preview, error or event. Only validated data on the server can change the simulated state. A successful change invalidates older reviews. URL, action and role choices must be checked again on apply. Read-only inspections discard changes.

### Shared state contracts

- Workspace creates `state.source` with repository, branch, root, runtime, mode and output for newly created applications. Workspace and Delivery use `operations/workspace/manifests.js` to validate component roots and static outputs at import and build. A build failure is recorded as a release with no traffic. Reusing a reviewed image skips source validation. Empty deployment timestamps identify stages that have never served traffic.
- Runtime uses `state.runtime` for worker, scheduler and web configuration. Command source filters belong to Runtime and are partitioned by role. Other modules must not write `commandFilters`. The stack projection reads the deployed settings using Runtime's exported `deployedWeb` and `capacityWinner`. Temporary schedules change replica bounds only. A detached data or WebSocket binding must disappear from the stack.
- Delivery, Runtime and Governance coordinate through `state.pending` and `state.applied` marker arrays. Delivery publishes `state.traffic`, `state.latestReady`, `state.latestBuilt`, `scope.revision` and `scope.deployed`. Observability reads the serving state. The shared `scope.status` distinguishes Ready, Running and Stopped.
- A sandbox failure normally discards the attempted changes. Only a trusted handler that has recorded a failure in its history may return `status: "failed"` with `recordFailure: true`. This internal flag commits the recorded state, increments the version and expires old drafts. Clients cannot supply it. Unknown outcomes and read-only actions still discard their working copies.
- Data owns `ctx.org.data`. The dashboard reads only attached development resources and regenerates safe summaries. A service with the same name in another project must never inherit the pinned NotaryDash topology.
- Use `ctx.actor` for the selected simulation identity, including an invited member. For a member, `ctx.role` is only the baseline operator role. `ctx.member` narrows the allowed destinations, commands, environments and preview visibility. Project and application grants match the project and stable `appId`. A matching display name or service name never confers access.
- Governance uses `ctx.account` for actor-specific preferences and `ctx.settingsFor(target)` for administrator staging in another authorized environment of the same project. Scope changes clear local form, detail and review state. A draft must match the selected role, environment, version and recomputed summary.
- Sandbox pages use the existing `SandboxWorkspace`, Nuxt UI action and field controls, and `JsonResponse` for structured details. The JSON component uses the JSON grammar from highlight.js and renders text tokens in local 12px JetBrains Mono. Keep JSON and the clipboard value identical, with two-space indentation. Never pass provider markup through `v-html`.

## Reproducing the story checks

| Command | What it exercises |
| --- | --- |
| `pnpm stories:check` | Checks the [acceptance guide](acceptance.md) against the original story manifest, all registered domains, their views, field choices and scoped links. |
| `pnpm stories:docs` | Rebuilds that guide from `scripts/stories.json`, each domain's `coverage.json` and the permission-filtered catalog. Inspect the diff. |
| `pnpm stories:exercise` | Runs the projected default forms through review and apply, with a fresh world per action. Disabled actions and row actions without a current target stay unavailable. A missing target, unrecognized denial, unintended failure or version change fails the check. |
| `pnpm test:views` | Opens each starting role's destinations at 390px on the built app, checks page width and inspects the first available JSON row. The sweep uses port 49191. |
| `IRIS_BROWSER=webkit IRIS_DESKTOP=1 pnpm test:views` | Uses desktop command search at 1440px. Set the engine to `chromium`, `webkit` or `firefox`. Supply the matching Playwright browser and use a separate test profile. Run viewport checks sequentially. |
| `pnpm screenshots` | Rebuilds fixture screenshots for the overview, permission, release and preference flows. |

Use domain tests for follow-up steps and failures requiring seeded state. A visible view does not guarantee that a given role can perform every action on it. The acceptance guide separates simulated evidence from checks that need authorized external systems.
