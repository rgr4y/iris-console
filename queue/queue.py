#!/usr/bin/env python3
"""Atomic single-host work queue for agents."""
import argparse
import getpass
import json
import re
import secrets
import sqlite3
import sys
import time
import warnings
from pathlib import Path

DEFAULT_DB = str(Path(__file__).resolve().parent / "queue.sqlite3")

LEASE = 1800

def connect(path):
    db = sqlite3.connect(path, timeout=30, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.create_function("agent_id", 1, lambda value: value.strip().casefold())
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute("""CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL,
            notion_url TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'ready', owner TEXT, token TEXT,
            reported_at REAL, report TEXT)""")
        columns = {row[1] for row in db.execute("PRAGMA table_info(tasks)")}
        for name in ("digest", "reviewer", "review_token", "reviewed_digest", "review_report"):
            if name not in columns:
                db.execute(f"ALTER TABLE tasks ADD COLUMN {name} TEXT")
        db.execute("CREATE TABLE IF NOT EXISTS contributors (task_id TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(task_id, owner))")
        db.execute("INSERT OR IGNORE INTO contributors SELECT id, owner FROM tasks WHERE owner IS NOT NULL")
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_events'").fetchone():
            db.execute("""CREATE TABLE task_events (
                id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, scope TEXT NOT NULL,
                agent TEXT, event TEXT NOT NULL, at REAL, digest TEXT, message TEXT)""")
            db.execute("CREATE INDEX task_history ON task_events(task_id, id)")
            # Earlier schemas retained only the last note. Do not infer its timestamp.
            db.execute("""INSERT INTO task_events(task_id, scope, agent, event, digest, message)
                         SELECT id, scope, owner, 'prior-work', digest, report FROM tasks WHERE report IS NOT NULL""")
            db.execute("""INSERT INTO task_events(task_id, scope, agent, event, digest, message)
                         SELECT id, scope, reviewer, 'prior-review', reviewed_digest, review_report
                         FROM tasks WHERE review_report IS NOT NULL""")
        db.execute("COMMIT")
    except BaseException:
        db.execute("ROLLBACK")
        db.close()
        raise
    return db

def record(db, task, agent, event, now, message=None):
    db.execute("""INSERT INTO task_events(task_id, scope, agent, event, at, digest, message)
               SELECT id, scope, ?, ?, ?, digest, ? FROM tasks WHERE id=?""",
               (agent, event, now, message, task))

def history(db, task):
    return [dict(row) for row in db.execute(
        "SELECT scope,agent,event,at,digest,message FROM task_events WHERE task_id=? ORDER BY id", (task,))]

def expired(db, now):
    db.execute("UPDATE tasks SET status='ready', owner=NULL, token=NULL, reported_at=NULL WHERE status='claimed' AND reported_at<=?", (now-LEASE,))

    db.execute("UPDATE tasks SET status='review', reviewer=NULL, review_token=NULL, reported_at=NULL WHERE status='reviewing' AND reported_at<=?", (now-LEASE,))

def claim(db, owner, now=None, task_id=None):
    if not owner or owner != owner.strip():
        raise ValueError("owner required")
    db.execute("BEGIN IMMEDIATE")
    try:
        now = time.time() if now is None else now
        expired(db, now)
        row = db.execute("""SELECT * FROM tasks t WHERE status='ready' AND (? IS NULL OR t.id=?)
            AND NOT EXISTS (SELECT 1 FROM tasks x WHERE x.status IN ('claimed','review','reviewing') AND x.scope=t.scope)
            ORDER BY priority DESC, id LIMIT 1""", (task_id, task_id)).fetchone()
        if row:
            db.execute("INSERT OR IGNORE INTO contributors VALUES (?,?)", (row['id'], owner))
            token = "w_" + secrets.token_urlsafe(32)
            db.execute("UPDATE tasks SET status='claimed', owner=?, token=?, reported_at=?, report=NULL, digest=NULL, review_report=NULL, reviewer=NULL WHERE id=?", (owner, token, now, row['id']))
            record(db, row["id"], owner, "claim", now)
            row = db.execute("SELECT * FROM tasks WHERE id=?", (row['id'],)).fetchone()
        db.execute("COMMIT")
        return dict(row) if row else None
    except BaseException:
        db.execute("ROLLBACK")
        raise

def update(db, task, token, report, finish=False, now=None, digest=None):
    if finish and (not digest or not re.fullmatch(r"[0-9a-fA-F]{64}", digest)):
        raise ValueError("64-character hexadecimal artifact digest required")
    if not report.strip():
        raise ValueError('report must not be blank')
    db.execute("BEGIN IMMEDIATE")
    try:
        now = time.time() if now is None else now
        expired(db, now)
        cursor = db.execute("UPDATE tasks SET reported_at=?, report=?, status=?, digest=? WHERE id=? AND token=? AND status='claimed'",
                            (now, report, 'review' if finish else 'claimed', digest if finish else None, task, token))
        if cursor.rowcount != 1:
            raise ValueError("claim expired, replaced, or invalid")
        agent = db.execute("SELECT owner FROM tasks WHERE id=?", (task,)).fetchone()["owner"]
        record(db, task, agent, "finish" if finish else "report", now, report)
        db.execute("COMMIT")
    except BaseException:
        db.execute("ROLLBACK")
        raise

def review_claim(db, reviewer, now=None, task_id=None):
    if not reviewer or reviewer != reviewer.strip():
        raise ValueError("reviewer required")
    db.execute("BEGIN IMMEDIATE")
    try:
        now = time.time() if now is None else now
        expired(db, now)
        row = db.execute("SELECT * FROM tasks t WHERE status='review' AND (? IS NULL OR id=?) AND NOT EXISTS (SELECT 1 FROM contributors c WHERE c.task_id=t.id AND agent_id(c.owner)=agent_id(?)) ORDER BY priority DESC,id LIMIT 1", (task_id, task_id, reviewer)).fetchone()
        if row:
            db.execute("UPDATE tasks SET status='reviewing', reviewer=?, review_token=?, reported_at=?, review_report=NULL WHERE id=?", (reviewer, "r_" + secrets.token_urlsafe(32), now, row['id']))
            record(db, row["id"], reviewer, "review-claim", now)
            row = db.execute("SELECT * FROM tasks WHERE id=?", (row['id'],)).fetchone()
        db.execute("COMMIT")
        result = dict(row) if row else None
        if result:
            result.pop("token", None)
        return result
    except BaseException:
        db.execute("ROLLBACK")
        raise

def review(db, task, token, digest, message, decision, now=None):
    if not digest.strip() or not message.strip():
        raise ValueError("digest and review message required")
    db.execute("BEGIN IMMEDIATE")
    try:
        now = time.time() if now is None else now
        expired(db, now)
        row = db.execute("SELECT * FROM tasks WHERE id=? AND status='reviewing' AND review_token=? AND digest=?", (task, token, digest)).fetchone()
        if not row:
            raise ValueError("review expired, replaced, or digest mismatch")
        record(db, task, row["reviewer"], "review-" + decision, now, message)
        status = {'approve': 'done', 'reject': 'ready', 'report': 'reviewing'}[decision]
        db.execute("UPDATE tasks SET status=?, review_report=?, reported_at=?, reviewed_digest=?, review_token=CASE WHEN ?='report' THEN review_token ELSE NULL END, token=CASE WHEN ?='reject' THEN NULL ELSE token END, owner=CASE WHEN ?='reject' THEN NULL ELSE owner END WHERE id=?", (status, message, now, digest if decision == 'approve' else None, decision, decision, decision, task))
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
    take.add_argument('--id')
    for action in ('report', 'finish'):
        sub = commands.add_parser(action)
        sub.add_argument('id')
        sub.add_argument('token', nargs='?', help='legacy positional token; omit for a private prompt')
        sub.add_argument('message')
    commands.choices['finish'].add_argument('--digest', required=True)
    rt = commands.add_parser('review-claim')
    rt.add_argument('--agent', required=True)
    rt.add_argument('--id')
    for action in ('approve', 'reject', 'review-report'):
        sub = commands.add_parser(action)
        sub.add_argument('id')
        sub.add_argument('token', nargs='?', help='legacy positional token; omit for a private prompt')
        sub.add_argument('digest')
        sub.add_argument('message')
    commands.add_parser('history').add_argument('id')
    commands.add_parser('export')
    args = parser.parse_args()
    if hasattr(args, 'token') and args.token is None:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter('error', getpass.GetPassWarning)
                args.token = getpass.getpass('Private lease: ')
        except (EOFError, getpass.GetPassWarning):
            parser.error('lease input requires a terminal with hidden input')
    db = connect(args.db)
    if args.command == 'import':
        with open(args.file, encoding='utf-8') as file:
            tasks = json.load(file)
        with db:
            for task in tasks:
                db.execute("INSERT INTO tasks (id,title,scope,notion_url,priority) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                           (task['id'], task['title'], task['scope'], task['notion_url'], task.get('priority', 0)))
        print(json.dumps({'imported': len(tasks)}))
    elif args.command == 'history':
        print(json.dumps(history(db, args.id), indent=2))
    elif args.command == 'claim':
        print(json.dumps(claim(db, args.agent, task_id=args.id)))
    elif args.command == 'review-claim':
        print(json.dumps(review_claim(db, args.agent, task_id=args.id)))
    elif args.command in ('approve', 'reject', 'review-report'):
        review(db, args.id, args.token, args.digest, args.message, 'report' if args.command == 'review-report' else args.command)
        print(json.dumps({'ok': True}))
    elif args.command in ('report', 'finish'):
        update(db, args.id, args.token, args.message, args.command == 'finish', digest=getattr(args, 'digest', None))
        print(json.dumps({'ok': True}))
    else:
        db.execute("BEGIN IMMEDIATE")
        expired(db, time.time())
        rows = [dict(row) for row in db.execute("SELECT id,title,scope,notion_url,priority,status,owner,reported_at,report,digest,reviewer,reviewed_digest,review_report FROM tasks ORDER BY priority DESC,id")]
        db.execute("COMMIT")
        print(json.dumps(rows, indent=2))
if __name__ == '__main__':
    try:
        main()
    except (ValueError, sqlite3.Error, OSError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
