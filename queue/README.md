# Agent work queue

A local SQLite coordinator for agents sharing the same machine and database file. Notion remains the source for story details. Export shows current coordination state for a separate Notion sync.

Import JSON array entries with id, title, scope, notion_url and optional integer priority. Existing IDs are never overwritten.

```sh
python3 queue.py import tasks.json
python3 queue.py claim --agent agent-name
python3 queue.py report TASK_ID TOKEN 'Progress and handoff'
python3 queue.py finish TASK_ID TOKEN 'Evidence and result' --digest SHA256
python3 queue.py review-claim --agent independent-reviewer
python3 queue.py review-report TASK_ID REVIEW_TOKEN SHA256 'Progress'
python3 queue.py approve TASK_ID REVIEW_TOKEN SHA256 'Review evidence'
python3 queue.py reject TASK_ID REVIEW_TOKEN SHA256 'Changes required'
python3 queue.py history TASK_ID
python3 queue.py export
python3 -m unittest -v
```

A claim expires 30 minutes after its last report. Another agent can then claim the task. A fresh token fences old reports and completion. Report regularly and before making changes. Scope is an exact string, so assign the same scope to mutually conflicting tasks. Claims, expiration, and scope selection run in one SQLite write transaction. Local locking does not coordinate separate databases or reliably support network filesystems. Do not put tokens into Notion or commit the database.

## Notion import

`NOTION_TOKEN=... python3 notion.py --db queue.sqlite3` reads the configured Notion data source with API version 2025-09-03. The connection needs read access to the data source. Only rows with Status Ready and nonempty Agent scope are eligible. The local queue uses Notion page IDs as task IDs, scopes as exact conflict groups, and P0/P1/P2 priorities. The Story key and Name must be present.

A complete successful paginated read precedes reconciliation. Previously imported rows no longer eligible are withdrawn locally and any active token is revoked. Keep Status Ready throughout a local claim when using this read-only import. This bridge does not write Building, Verifying, reports or timestamps to Notion. Export coordination state for manual updates. A write-through sync needs concurrency and failure handling before it can safely maintain those statuses.

For a manual MCP export, save an array of Notion API page objects with properties and page URL, then run `python3 notion.py --pages-json pages.json`. For an already normalized seed, use `queue.py import` with the format above. Seeded tasks are not reconciled by Notion.

References: [Query a data source](https://developers.notion.com/reference/query-a-data-source), [API versioning](https://developers.notion.com/reference/versioning), [Page properties](https://developers.notion.com/reference/page-property-values).

Finish reserves the scope for independent review and requires a 64-character hexadecimal artifact digest (for example, SHA-256). An agent who has never claimed the task must claim review in fresh context, inspect that exact artifact, and approve its digest. Rejection reopens the task. Review leases expire after 30 minutes without a review report; stale tokens cannot approve or reject. Use `--id TASK_ID` with `claim` or `review-claim` to select a specific eligible task. Implementation and review reports are retained separately. The digest is supplied by the worker and must be independently recomputed by the reviewer. Never put review tokens into Notion.

Agent names must be nonempty and have no leading or trailing whitespace; use a stable unique name. New worker and reviewer tokens begin with `w_` and `r_`. Existing tokens remain valid until their lease expires. For an older token beginning with `-`, place options before `--` and all positional arguments after it, for example `finish --digest DIGEST -- ID TOKEN MESSAGE` or `approve -- ID TOKEN DIGEST MESSAGE`. A newly assigned reviewer starts with an empty review report.

Read `history TASK_ID` before starting or reassigning work. It returns the previous workers’ and reviewers’ messages with their original identity, time and submission digest, even across rejection or lease expiry. Current assignment fields reset when a replacement takes over. Historical notes from older schema versions may have an unknown time or digest. The history excludes lease tokens.

## Codex plugin

The [plugin manifest](plugin/.codex-plugin/plugin.json) bundles all five Iris
skills under [`plugin/skills/`](plugin/skills). The repository marketplace
lists **Iris Console** as `iris-console@iris-local`. In Codex, open this
checkout as a trusted project, find **Iris Console** in the Plugins Directory,
and install it when needed. If the marketplace is absent from the CLI, register
and install it from the Iris repository root.

```sh
codex plugin marketplace add .
codex plugin add iris-console@iris-local
```

The skills operate on the active Iris checkout. Its queue scripts and SQLite
state live outside the plugin package. The checkout's `.agents/skills`
symlink also makes the same skill files available as project skills.
