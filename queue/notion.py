#!/usr/bin/env python3
"""Read opted-in Notion stories into the local coordinator."""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request
import queue

SOURCE = '43876953-5dd9-8122-9f09-000bad109b4f'

def text_property(properties, key, kind='rich_text'):
    prop = properties[key]
    if prop['type'] != kind:
        raise ValueError(f'{key} must be {kind}')
    return ''.join(item['plain_text'] for item in prop[kind]).strip()

def convert(page):
    properties = page['properties']
    scope = text_property(properties, 'Agent scope')
    status = properties['Status']['status']
    if not scope or not status or status['name'] != 'Ready':
        return None
    key = text_property(properties, 'Story key')
    title = text_property(properties, 'Name', 'title')
    if not key or not title:
        raise ValueError('Ready story requires Story key and Name')
    selection = properties['Priority']['select']
    priority = {'P0': 3, 'P1': 2, 'P2': 1}.get(selection['name'] if selection else None, 0)
    return {'id': page['id'], 'title': title, 'scope': scope,
            'notion_url': page['url'], 'priority': priority}

def query(token):
    cursor = None
    while True:
        payload = {'page_size': 100}
        if cursor:
            payload['start_cursor'] = cursor
        request = urllib.request.Request(
            f'https://api.notion.com/v1/data_sources/{SOURCE}/query',
            data=json.dumps(payload).encode(),
            headers={'Authorization': f'Bearer {token}', 'Notion-Version': '2025-09-03',
                     'Content-Type': 'application/json'}, method='POST')
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.load(response)
        yield from result['results']
        if not result['has_more']:
            break
        cursor = result['next_cursor']
        if not cursor:
            raise ValueError('Notion pagination cursor missing')

def reconcile(db, tasks):
    # All pages were read successfully before local mutation.
    db.execute('BEGIN IMMEDIATE')
    try:
        db.execute("""CREATE TABLE IF NOT EXISTS notion_managed (id TEXT PRIMARY KEY)""")
        ids = set()
        for task in tasks:
            identity = task['id']
            if identity in ids:
                raise ValueError('duplicate story ID')
            ids.add(identity)
            current = db.execute("SELECT scope,status FROM tasks WHERE id=?", (identity,)).fetchone()
            if current and current['status'] in ('claimed', 'review', 'reviewing') and current['scope'] != task['scope']:
                db.execute("UPDATE tasks SET status='ready',token=NULL,owner=NULL,review_token=NULL,reviewer=NULL,digest=NULL,reported_at=NULL WHERE id=?", (identity,))
            db.execute("""INSERT INTO tasks(id,title,scope,notion_url,priority)
                VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, scope=excluded.scope, notion_url=excluded.notion_url,
                priority=excluded.priority, status=CASE WHEN tasks.status='withdrawn' THEN 'ready' ELSE tasks.status END""",
                (identity, task['title'], task['scope'], task['notion_url'], task['priority']))
            db.execute("INSERT OR IGNORE INTO notion_managed VALUES (?)", (identity,))
        for row in db.execute("SELECT id FROM notion_managed").fetchall():
            if row['id'] not in ids:
                db.execute("UPDATE tasks SET status='withdrawn', token=NULL, owner=NULL, review_token=NULL, reviewer=NULL, digest=NULL, reported_at=NULL WHERE id=? AND status != 'done'", (row['id'],))
        db.execute('COMMIT')
    except BaseException:
        db.execute('ROLLBACK')
        raise

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', default=queue.DEFAULT_DB)
    parser.add_argument('--pages-json', help='Notion API-shaped page array exported using MCP')
    args = parser.parse_args()
    if args.pages_json:
        with open(args.pages_json, encoding='utf-8') as file:
            pages = json.load(file)
    else:
        token = os.environ.get('NOTION_TOKEN')
        if not token:
            parser.error('set NOTION_TOKEN or provide --pages-json')
        pages = list(query(token))
    tasks = [task for page in pages if (task := convert(page))]
    db = queue.connect(args.db)
    reconcile(db, tasks)
    print(json.dumps({'eligible': len(tasks)}))

if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, OSError, urllib.error.URLError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
