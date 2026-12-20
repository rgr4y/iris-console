---
name: iris-claim
description: Claim a task from a shared SQLite work queue, report progress, and submit the result for independent review.
---

Use the workspace's queue CLI and shared local SQLite database. The examples use `python3 queue/queue.py --db "$QUEUE_DB"` from the workspace root. Substitute the workspace's script path and set `QUEUE_DB` to the agreed database path. Confirm the database exists before running commands. Use a stable, unique agent name.

1. Run `python3 queue/queue.py --db "$QUEUE_DB" claim --agent NAME`. Add `--id TASK_ID` when asked to claim a specific task. Stop if the CLI returns `null`.
2. Run `python3 queue/queue.py --db "$QUEUE_DB" history TASK_ID`. Read the task brief from the workspace's source of record and stay within the claimed scope.
3. Keep the returned lease token private. Run `python3 queue/queue.py --db "$QUEUE_DB" report TASK_ID TOKEN 'Progress and next steps'` before editing and regularly during work. The lease expires after 30 minutes without a report. If a command reports an expired or replaced claim, stop work under that lease.
4. Run the relevant checks and compute a SHA-256 digest of the reviewable artifact using the workspace's agreed method. Include the artifact reference, digest method, and check results in the handoff. Submit with `python3 queue/queue.py --db "$QUEUE_DB" finish TASK_ID TOKEN 'Artifact reference and verification evidence' --digest SHA256`.
