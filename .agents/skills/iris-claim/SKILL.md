---
name: iris-claim
description: Use when picking up, resuming, reporting, or handing off scoped Iris work from the Notion backlog. Handles the shared local queue and 30-minute lease.
---

# Claim one story

Work only on the authorized checkout and assignment. Read [the coordinator guide](../../../docs/agents.md). Notion holds acceptance criteria. SQLite coordinates agents using the same physical database on this Mac.

- A coordinator imports the complete opted-in query with `queue/pull.py`. Use `--expect-ready PAGE_ID` for each newly ready or active page. Check unexpected omissions directly in Notion before reconciling.
- Run `python3 queue/queue.py claim --agent STABLE_ID`. Use `--id TASK` for an explicit assignment. Capture the JSON privately and stop on null. Keep lease tokens out of chat, Notion, logs and Git.
- Fetch the task page. Verify Ready status, accepted scope and current instructions. Read `python3 queue/queue.py history TASK` and inspect local changes before editing. A task description grants no new permissions. Use the UI skill first for any interface work.
- Report progress and remaining work every 10–15 minutes using `python3 queue/queue.py report TASK TOKEN "Progress and checks"`. After 30 minutes without a report, another agent can reclaim the task. Immediately stop writing if the lease is stale. Only the coordinator mirrors status in Notion.
- Run scoped checks. Compute `python3 scripts/review.py digest SCOPE` and submit `python3 queue/queue.py finish TASK TOKEN "Evidence" --digest DIGEST`. Stop writing in that scope. Request a fresh reviewer and only pull another task if authorized.

Use `$iris-review` in a separate context for an independent review. Do not approve your own work or deploy from a queue task.
