---
name: iris-claim
description: Claim one shared SQLite queue task, report progress and submit it for independent review.
---

Use the workspace queue CLI with its existing shared database, e.g. `python3 queue/queue.py --db "$QUEUE_DB"`. Set `QUEUE_DB` to the verified file and use a stable, unique `NAME`.

1. Run `claim --agent NAME` with optional `--id TASK_ID`. Capture JSON privately without logging it. Stop on `null`.
2. Read `history TASK_ID` and the source brief. Stay within scope. Use the hidden prompt for the lease.
3. Run `report TASK_ID 'Progress'` before editing and every 10–15 minutes. Stop if replaced or expired (30 minutes).
4. Verify the work, compute the agreed digest and run `finish TASK_ID 'Artifact, method and checks' --digest SHA256`.
