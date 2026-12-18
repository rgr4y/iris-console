# Agent work queue

A local SQLite coordinator for agents sharing the same machine and database file. Notion remains the source for story details. Export shows current coordination state for a separate Notion sync.

Import JSON array entries with id, title, scope, notion_url and optional integer priority. Existing IDs are never overwritten.

```sh
python3 queue.py import tasks.json
python3 queue.py claim --agent agent-name
python3 queue.py report TASK_ID TOKEN 'Progress and handoff'
python3 queue.py finish TASK_ID TOKEN 'Evidence and result'
python3 queue.py export
python3 -m unittest -v
```

A claim expires 30 minutes after its last report. Another agent can then claim the task. A fresh token fences old reports and completion. Report regularly and before making changes. Scope is an exact string, so assign the same scope to mutually conflicting tasks. Claims, expiration, and scope selection run in one SQLite write transaction. Local locking does not coordinate separate databases or reliably support network filesystems. Do not put tokens into Notion or commit the database.

## Notion import

`NOTION_TOKEN=... python3 notion.py --db queue.sqlite3` reads the configured Notion data source with API version 2025-09-03. The connection needs read access to the data source. Only rows with Status Ready and nonempty Agent scope are eligible. The local queue uses Notion page IDs as task IDs, scopes as exact conflict groups, and P0/P1/P2 priorities. The Story key and Name must be present.

A complete successful paginated read precedes reconciliation. Previously imported rows no longer eligible are withdrawn locally and any active token is revoked. Keep Status Ready throughout a local claim when using this read-only import. This bridge does not write Building, Verifying, reports or timestamps to Notion. Export coordination state for manual updates. A write-through sync needs concurrency and failure handling before it can safely maintain those statuses.

For a manual MCP export, save an array of Notion API page objects with properties and page URL, then run `python3 notion.py --pages-json pages.json`. For an already normalized seed, use `queue.py import` with the format above. Seeded tasks are not reconciled by Notion.

References: [Query a data source](https://developers.notion.com/reference/query-a-data-source), [API versioning](https://developers.notion.com/reference/versioning), [Page properties](https://developers.notion.com/reference/page-property-values).
