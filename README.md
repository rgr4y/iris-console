# Iris Console

Iris Console is an application operations layer on top of Google Cloud (GCP), built for the NotaryDash stack with Nuxt 4 and Nuxt UI. It brings compute, jobs, data services, and deployments into an environment-scoped workspace where teams can review changes and manage day-to-day access.

Infrastructure operations run in a sandbox by default. Google sign-in verifies identity, and a separately configured backend service account handles [optional live job execution](docs/live-jobs.md). The fixture identity picker is available in explicit test modes.

## Start with the stack

Open [Iris](https://iris.notarydash.com) or [localhost](http://localhost:4786) and choose **Continue with Google**. Sign-in verifies the web identity. The infrastructure data and changes are simulated.

| To test | Where to go | How to leave |
| --- | --- | --- |
| Daily operations and training | **Open sandbox**. Pick a role and environment, then use ⌘ K or Ctrl K to find a workflow. | **Leave sandbox** takes you back to the console. |
| Advanced test access | **Open QA as Admin** opens the test workspace. Use the role picker to compare simulated access. | **Exit QA** restores the signed-in Google identity. |
| End the web session | Open **Account** and select **Sign out**. | The sign-in screen returns. |

QA and the operations sandbox have separate in-memory state. QA access is simulated, grants no Google permissions and triggers no live jobs. Exiting QA leaves the session active. Signing out, session expiry or restarting the listener ends access to its test state. Enter synthetic values only.

### Three checks to try

1. On **Overview**, inspect the queue and worker counts, then open the database block and **Resource JSON** for a [formatted API response](docs/json-response.png). Use **Show specifications** for additional stack details.
2. On **Settings**, hover a [permission key](docs/permission-hover.png). Tab to its information button or tap it on a phone. Switch to the Viewer and check which keys remain. In **Access**, compare a permission set with an individual override.
3. As Admin, open **Inventory → Edit secret → Load test value** for `notarydash-prod-dotenv`. Change the [synthetic text](docs/secret-editor.png) and choose **Review new version**. The [confirmation](docs/secret-confirmation.png) lists Web and Queue on v26, the migration job on `latest` and Scheduler on v25. **Create new version** adds v27 to a fresh fixture. Numeric pins stay in place. **Cancel** leaves the current version unchanged.

[Operations sandbox](docs/sandbox-1400.png) · [Mobile](docs/sandbox-390.png) · [Release review](docs/release-review-390.png) · [Sandbox walkthrough](docs/development.md#optional-sandbox-walkthrough) · [Acceptance checks by story](docs/acceptance.md)

Open [the four redeploy designs](docs/quick-actions/index.html) from a local checkout to compare the dropdown, favorites, command palette and deploy bar. These are mockups. The gallery cannot start a deployment.

## Local Google sign-in

Use Node 26, pnpm 12.11.2 and Python 3. Install a Google OAuth web client JSON at `~/.config/iris-console/oauth.json` with mode 0600. Register exact redirects `http://localhost:4786` and `https://iris.notarydash.com`. Keep the client outside the checkout. Use a Google account allowed by the development consent screen.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm tunnel:origin
```

Open [Iris locally](http://localhost:4786) or [through the tunnel](https://iris.notarydash.com). The origin serves the built app on all IPv4 interfaces on port 4786. For the public hostname it expects a loopback connection from the tunnel, the original Host header and HTTPS in X-Forwarded-Proto. Other LAN clients should use the HTTPS link. Local and public cookies are separate. Never point the tunnel at a test-mode server.

For hot reload use `pnpm dev` on a trusted development network in place of the built listener. Keep the public hostname off the Nuxt development server. The standalone launcher on 4783 links to local sign-in on 4786.

Google login requests only `openid`, `email` and `profile`. The server verifies the identity token, state, PKCE, email status and nonce. It stores no Google access or refresh token. On the HTTPS site, Keep me signed in remembers this browser for seven days across restarts. The private server database at `~/.config/iris-console/sessions/web.sqlite` stores a session hash, verified identity, optional Google photo URL and expiry. Signing out revokes it. Unchecked, localhost and live-job sessions last 15 minutes in memory. Sandbox changes remain temporary. No Google Cloud CLI or Google Cloud grant is needed.

The signed-in account has no verified Cloud Run permissions. Google lists only the broad Cloud Platform scope for [service permission checks](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.services/testIamPermissions), so Iris skips that check. Project permissions cannot stand in for a service-specific check. Previously granted Google permissions are not revoked by a change to this app.

## Disposable development fixtures

```sh
pnpm build
PORT=4799 node server/index.js --ephemeral
```

Use [the loopback QA console](http://127.0.0.1:4799/#overview) for direct fixture access without sign-in. Tabs on this listener share the same disposable workspace. Never expose it to the network. The separate [IAM probe](docs/gcp.md#isolated-iam-adapter) accepts a supplied credential.

Run `pnpm check` for the build, isolated tests and browser sweep. Run `pnpm verify` to include independent approvals. `pnpm stories:check` checks every original story against the server catalog without building. `pnpm stories:exercise` also exercises available default actions in separate worlds.

Install the matching Chromium shell once with `pnpm exec playwright install --only-shell chromium`. For an existing compatible browser, set `CHROMIUM` to its executable path. Tests never need Google credentials. Run `pnpm screenshots` after a build to regenerate the previews in `docs/`.

## Try the disposable fixtures

1. [Overview](http://127.0.0.1:4799/#overview) shows network, compute, data, and service blocks. Inspect the database for provider JSON. The external storage block shows unknown capacity because bucket inventory is unavailable.
2. Open [Access](http://127.0.0.1:4799/#access) as Rob. Select Alex, add Capacity and save. Switch to Alex, open Compute, and review a scaling change. Return to Rob to see the audit event.
3. In Releases, compare two revisions and review a simulated rollback. Cancel from the dialog or confirm to update the fixture.
4. In Settings, turn on interface sounds to preview a cue. The preference is local to this browser. Motion follows the system by default. Choose Standard or Reduced in Settings to override it.

## Start here for development

Iris Console development skills are available in this checkout. Queue coordination skills ship with the [Iris Queue Codex plugin](queue/README.md#codex-plugin). Start any interface change with [`$iris-nuxt-ui`](.agents/skills/iris-nuxt-ui/SKILL.md) and `pnpm ui:find <interaction>`. Reuse the existing Iris composition and Nuxt UI primitive. Builds enforce the local UI check.

See the [folder and scope map](docs/development.md), [Notion handoff](docs/agents.md), [work queue](queue/README.md), [API boundary](docs/gcp.md) and [review records](docs/reviews).
