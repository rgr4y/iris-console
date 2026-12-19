---
name: iris-review
description: Use for independent acceptance of an Iris submission, a review rejection, or checking that approved files have not changed before integration.
---

# Review the submitted files

Begin in a fresh agent with no implementation history. Reject the assignment if you contributed to the change. Read the task, [scope map](../../../docs/development.md), and [review procedure](../../../docs/agents.md). Work read-only apart from your assigned queue decision.

1. Capture `python3 queue/queue.py review-claim --agent REVIEWER --id TASK` privately. Stop on null. Keep the review token secret. Read the criteria and previous handoff notes.
2. Compute `python3 scripts/review.py digest SCOPE`. Compare it to the submitted digest. Inspect actual files and behavior independently. Look for a Nuxt UI equivalent of each custom interaction, scope changes, inaccessible states, data leakage and untested failure paths. Use the installed source and isolated fixtures. Never contact live infrastructure.
3. Run relevant tests against the matching build. Coordinate shared build output and test ports. Use `python3 queue/queue.py review-report TASK TOKEN SUBMITTED_DIGEST "Progress"` every 10–15 minutes. After 30 minutes without a report the claim is stale. Stop immediately, give the coordinator a handoff without tokens, and leave the next decision to a valid new review claim. The replacement reviewer reads `python3 queue/queue.py history TASK` and recomputes the digest independently.
4. Recompute the digest after testing. On mismatch or failed criteria, use `python3 queue/queue.py reject TASK TOKEN SUBMITTED_DIGEST "Reproduction and expected fix"`. Otherwise use `python3 queue/queue.py approve TASK TOKEN DIGEST "Checks and evidence"`. Do not amend the implementation or its review record yourself.
5. Report the decision, digest, evidence and any unverified behavior to the coordinator. They attest fresh context with `pnpm review:record TASK --fresh-context`, include any earlier contributors, then run `pnpm verify`. A rejection needs a new submission and fresh reviewer. No publication is implied.
