# Iris for NotaryDash

A loopback-only Vue 3 and Bootstrap console. Google API responses and identity selection are local fixtures. No cloud credentials, cloud SDK calls, SSH, or proxy to live APIs. Use Node 26. Run `npm ci`, `npm run build`, then `npm start`. Open http://127.0.0.1:4783. The server serves the built app. Opening the HTML directly will not work.

Use Access as Rob, grant Alex the Capacity set, save and switch identities. Change web capacity in Services. Switch back to Rob to inspect Audit. Open the API response disclosures in Services and Inventory. Compare releases and simulate migration or rollback. The initial fixture data is based on local deployment scripts. Edits persist in .local/state.json. Use `PORT=4786 node server/index.js --ephemeral` for a fresh disposable instance.

For tests build first and run `npx playwright install chromium` then `npm test`. Alternatively set CHROMIUM to a local compatible headless shell. Tests use a separate, nonpersistent server at 127.0.0.1:4784.

See [API and GCP handoff](docs/gcp.md), [agent workflow](docs/agents.md), [queue](queue/README.md) and [Iris theme](docs/Iris-guide.pdf). Keep demo mode on loopback. The identity selector intentionally permits admin impersonation.
