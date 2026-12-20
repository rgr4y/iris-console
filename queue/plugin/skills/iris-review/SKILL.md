---
name: iris-review
description: Independently verify a submission in a shared SQLite work queue and record approval or changes required.
---

Use the workspace's queue CLI and the same local SQLite database used by the worker. The examples use `python3 queue/queue.py --db "$QUEUE_DB"` from the workspace root. Substitute the workspace's script path and set `QUEUE_DB` to the agreed database path. Confirm the database exists before running commands. Use a stable, unique agent name.

1. Run `python3 queue/queue.py --db "$QUEUE_DB" review-claim --agent NAME`. Add `--id TASK_ID` to review a specific task. Stop if the CLI returns `null`. Review only work you did not contribute to.
2. Run `python3 queue/queue.py --db "$QUEUE_DB" history TASK_ID` and read the task brief and worker handoff. Inspect the exact submission, independently recompute its digest using the agreed method, and run the checks needed to verify the result.
3. Keep the review token private. Refresh the 30-minute lease with `python3 queue/queue.py --db "$QUEUE_DB" review-report TASK_ID REVIEW_TOKEN SHA256 'Review progress'` using the queued submission digest. Stop if the lease expires or the CLI rejects the token.
4. Recompute the digest before deciding. If it matches the queued digest and the work meets the brief, run `python3 queue/queue.py --db "$QUEUE_DB" approve TASK_ID REVIEW_TOKEN SHA256 'Review evidence'`. For changes required, run `python3 queue/queue.py --db "$QUEUE_DB" reject TASK_ID REVIEW_TOKEN SHA256 'Findings and required changes'` with the queued digest. If the submitted artifact cannot be reproduced or its digest differs, document that in the rejection.
