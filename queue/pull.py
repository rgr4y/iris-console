"""Consume a complete Notion MCP query result from standard input."""
import json
import sys
from uuid import UUID
from urllib.parse import urlparse
import notion
import queue

def normalize(result):
    if result.get('has_more') is not False or result.get('data_source_ids') != [notion.SOURCE]:
        raise ValueError('Expected the complete Cloud Operations Backlog query')
    tasks = []
    for row in result['results']:
        if row['Status'] != 'Ready' or not (row['Agent scope'] or '').strip():
            continue
        url = urlparse(row['url'])
        if url.hostname != 'app.notion.com' or not row['Story key'] or not row['Name']:
            raise ValueError('Missing Notion URL, key or title')
        tasks.append(dict(id=str(UUID(url.path.split('/')[-1])), title=row['Name'],
                          scope=row['Agent scope'].strip(), notion_url=row['url'],
                          priority={'P0':3,'P1':2,'P2':1}.get(row['Priority'],0)))
    return tasks

if __name__ == '__main__':
    tasks = normalize(json.load(sys.stdin))
    notion.reconcile(queue.connect(queue.DEFAULT_DB), tasks)
    print('Eligible stories:', len(tasks))
