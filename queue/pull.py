"""Consume a complete Notion MCP query result from standard input."""
import argparse
import json
import sys
from uuid import UUID
from urllib.parse import urlparse
import notion
import queue

def normalize(result, expected=()):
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
    missing = {str(UUID(identity)) for identity in expected} - {task['id'] for task in tasks}
    if missing:
        raise ValueError('Expected Ready pages missing. Recheck Notion before importing: ' + ', '.join(sorted(missing)))
    return tasks


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', default=queue.DEFAULT_DB)
    parser.add_argument('--expect-ready', action='append', default=[], metavar='PAGE_ID',
                        help='Abort without writes if an expected Ready page has not reached the query index')
    args = parser.parse_args()
    try:
        tasks = normalize(json.load(sys.stdin), args.expect_ready)
        notion.reconcile(queue.connect(args.db), tasks)
        print('Eligible stories:', len(tasks))
    except (ValueError, KeyError, OSError) as error:
        parser.error(str(error))
