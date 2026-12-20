---
name: iris-review
description: Independently verify a shared SQLite queue submission and approve it or request changes.
---

Use the same workspace CLI and existing database as the worker, e.g. `python3 queue/queue.py --db "$QUEUE_DB"`. Set `QUEUE_DB` to the verified file and use a stable, unique `NAME`.

1. Run `review-claim --agent NAME` with optional `--id TASK_ID`. Capture JSON privately without logging it. Stop on `null` or if you contributed.
2. Read `history TASK_ID` and the brief. Check the artifact and digest before and after testing.
3. Use the hidden prompt for the lease. Run `review-report TASK_ID SHA256 'Progress'` every 10–15 minutes. Stop if replaced or expired (30 minutes).
4. With the submitted digest, run `approve TASK_ID SHA256 'Evidence'` only on a match and passing checks. Otherwise run `reject TASK_ID SHA256 'Findings'`.
