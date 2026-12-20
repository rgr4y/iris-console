---
name: iris-enqueue
description: Turn an approved work brief into one or more tasks in the shared SQLite queue and verify they were added.
---

Use the workspace's queue CLI and shared local SQLite database. The examples use `python3 queue/queue.py --db "$QUEUE_DB"` from the workspace root. Substitute the workspace's script path and set `QUEUE_DB` to the agreed database path. Confirm the database exists before running commands.

1. Identify the requested tasks and where workers can read each brief and its acceptance criteria. Check the current queue with `python3 queue/queue.py --db "$QUEUE_DB" export`. Use stable, unused IDs. Give tasks that could conflict the same exact scope string. Use integer priority only when needed. Higher integers are claimed first.
2. Write a temporary JSON array with an `id`, `title`, `scope`, and `notion_url` for each task. The CLI uses the legacy `notion_url` key for the brief reference. It can carry a Notion URL, another accessible link, or a path that workers can resolve from the workspace root.

   ```json
   [
     {
       "id": "docs-42",
       "title": "Document the queue workflow",
       "scope": "queue-docs",
       "notion_url": "docs/work/docs-42.md"
     }
   ]
   ```

3. Run `python3 queue/queue.py --db "$QUEUE_DB" import TASKS_JSON`, then run `export` again. Existing IDs are preserved, and the import count reports entries read. Use the exported records to confirm which IDs and task details are in the queue. Report any collisions and remove the temporary JSON file when finished.
