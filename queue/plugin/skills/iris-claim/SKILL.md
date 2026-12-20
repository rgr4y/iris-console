---
name: iris-claim
description: Claim one Iris queue task, report progress, and submit it for review.
---

- From the Iris checkout, run `python3 queue/queue.py claim --agent NAME`. Stop on `null`.
- Read the Notion story and `python3 queue/queue.py history TASK_ID`. Work within the claimed scope.
- Capture claim JSON privately without logging it and enter the lease at the hidden prompt. Report progress and submit test evidence plus the scope digest using `docs/agents.md`.
