---
name: iris-review
description: Independently review an Iris queue submission and record the decision.
---

- From the Iris checkout, run `python3 queue/queue.py review-claim --agent NAME --id TASK_ID`. Stop on `null`. Review only work you did not contribute to.
- Read the story, inspect the changes, run relevant checks, and compare the scope digest before and after.
- Keep the review token private. Record approval or rejection using `docs/agents.md`.
