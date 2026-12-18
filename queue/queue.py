#!/usr/bin/env python3
"""Atomic single-host work queue for agents."""
import argparse
import json
import secrets
import sqlite3
import sys
import time
from pathlib import Path

DEFAULT_DB = str(Path(__file__).resolve().parent / "queue.sqlite3")

LEASE = 1800

def connect(path):
    db = sqlite3.connect(path, timeout=30, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("""CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL,
        notion_url TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ready', owner TEXT, token TEXT,
        reported_at REAL, report TEXT)""")
    return db

def expired(db, now):
    db.execute("UPDATE tasks SET status='ready', owner=NULL, token=NULL, reported_at=NULL WHERE status='claimed' AND reported_at<=?", (now-LEASE,))

def claim(db, owner, now=None):
    now = time.time() if now is None else now
    db.execute("BEGIN IMMEDIATE")
    try:
        expired(db, now)
        row = db.execute("""SELECT * FROM tasks t WHERE status='ready'
            AND NOT EXISTS (SELECT 1 FROM tasks x WHERE x.status='claimed' AND x.scope=t.scope)
            ORDER BY priority DESC, id LIMIT 1""").fetchone()
        if row:
            token = secrets.token_urlsafe(32)
            db.execute("UPDATE tasks SET status='claimed', owner=?, token=?, reported_at=? WHERE id=?", (owner, token, now, row['id']))
            row = db.execute("SELECT * FROM tasks WHERE id=?", (row['id'],)).fetchone()
        db.execute("COMMIT")
        return dict(row) if row else None
    except BaseException:
        db.execute("ROLLBACK")
        raise

def update(db, task, token, report, finish=False, now=None):
    if not report.strip():
        raise ValueError('report must not be blank')
    now = time.time() if now is None else now
    db.execute("BEGIN IMMEDIATE")
    try:
        expired(db, now)
        cursor = db.execute("UPDATE tasks SET reported_at=?, report=?, status=? WHERE id=? AND token=? AND status='claimed'",
                            (now, report, 'done' if finish else 'claimed', task, token))
        if cursor.rowcount != 1:
            raise ValueError("claim expired, replaced, or invalid")
        db.execute("COMMIT")
    except BaseException:
        db.execute("ROLLBACK")
        raise

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', default=DEFAULT_DB)
    commands = parser.add_subparsers(dest='command', required=True)
    seed = commands.add_parser('import')
    seed.add_argument('file')
    take = commands.add_parser('claim')
    take.add_argument('--agent', required=True)
    for action in ('report', 'finish'):
        sub = commands.add_parser(action)
        sub.add_argument('id')
        sub.add_argument('token')
        sub.add_argument('message')
    commands.add_parser('export')
    args = parser.parse_args()
    db = connect(args.db)
    if args.command == 'import':
        with open(args.file, encoding='utf-8') as file:
            tasks = json.load(file)
        with db:
            for task in tasks:
                db.execute("INSERT INTO tasks (id,title,scope,notion_url,priority) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                           (task['id'], task['title'], task['scope'], task['notion_url'], task.get('priority', 0)))
        print(json.dumps({'imported': len(tasks)}))
    elif args.command == 'claim':
        print(json.dumps(claim(db, args.agent)))
    elif args.command in ('report', 'finish'):
        update(db, args.id, args.token, args.message, args.command == 'finish')
        print(json.dumps({'ok': True}))
    else:
        db.execute("BEGIN IMMEDIATE")
        expired(db, time.time())
        rows = [dict(row) for row in db.execute("SELECT id,title,scope,notion_url,priority,status,owner,reported_at,report FROM tasks ORDER BY priority DESC,id")]
        db.execute("COMMIT")
        print(json.dumps(rows, indent=2))
if __name__ == '__main__':
    try:
        main()
    except (ValueError, sqlite3.Error, OSError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
