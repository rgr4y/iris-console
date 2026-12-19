import tempfile
import unittest
from pathlib import Path
import queue as work

class QueueTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = work.connect(str(Path(self.tmp.name) / 'queue.db'))
        for identity, scope in [('a', 'ui'), ('b', 'ui'), ('c', 'api')]:
            self.db.execute("INSERT INTO tasks(id,title,scope,notion_url) VALUES (?,?,?,?)", (identity, identity, scope, 'https://notion.so/' + identity))

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def test_scope_exclusion_expiry_and_fencing(self):
        first = work.claim(self.db, 'one', 100)
        other = work.claim(self.db, 'two', 100)
        self.assertEqual((first['id'], other['id']), ('a', 'c'))
        self.assertIsNone(work.claim(self.db, 'three', 1899))
        replacement = work.claim(self.db, 'three', 1900)
        self.assertEqual(replacement['id'], 'a')
        with self.assertRaises(ValueError):
            work.update(self.db, 'a', first['token'], 'old', True, 1901, digest='a' * 64)
        work.update(self.db, 'a', replacement['token'], 'done', True, 1901, digest='a' * 64)
        self.assertEqual(work.claim(self.db, 'four', 1901)['id'], 'c')
        self.assertIsNone(work.review_claim(self.db, 'three', 1901))
        review = work.review_claim(self.db, 'reviewer', 1901)
        with self.assertRaises(ValueError):
            work.review(self.db, 'a', review['review_token'], 'wrong', 'ok', 'approve', 1902)
        work.review(self.db, 'a', review['review_token'], 'a' * 64, 'ok', 'approve', 1902)
        self.assertEqual(work.claim(self.db, 'four', 1902)['id'], 'b')

    def test_review_expiry_and_rejection(self):
        task = work.claim(self.db, 'author', 1)
        with self.assertRaises(ValueError):
            work.update(self.db, task['id'], task['token'], 'done', True, 2)
        work.update(self.db, task['id'], task['token'], 'done', True, 2, digest='a' * 64)
        first = work.review_claim(self.db, 'reviewer', 3)
        second = work.review_claim(self.db, 'reviewer2', 1803)
        with self.assertRaises(ValueError):
            work.review(self.db, 'a', first['review_token'], 'a' * 64, 'ok', 'approve', 1804)
        work.review(self.db, 'a', second['review_token'], 'a' * 64, 'fix', 'reject', 1804)
        self.assertEqual(work.claim(self.db, 'new', 1804)['id'], 'a')

    def test_contributors_remain_ineligible_and_evidence_preserved(self):
        first = work.claim(self.db, 'first', 1, task_id='a')
        second = work.claim(self.db, 'second', 1801, task_id='a')
        work.update(self.db, 'a', second['token'], 'implementation evidence', True, 1802, digest='b' * 64)
        self.assertIsNone(work.review_claim(self.db, 'first', 1803, task_id='a'))
        self.assertIsNone(work.review_claim(self.db, 'FIRST', 1803, task_id='a'))
        self.assertIsNone(work.review_claim(self.db, 'second', 1803, task_id='a'))
        reviewer = work.review_claim(self.db, 'third', 1803, task_id='a')
        self.assertNotIn('token', reviewer)
        work.review(self.db, 'a', reviewer['review_token'], 'b' * 64, 'review evidence', 'reject', 1804)
        row = self.db.execute("SELECT report,review_report FROM tasks WHERE id='a'").fetchone()
        self.assertEqual(tuple(row), ('implementation evidence', 'review evidence'))
        third = work.claim(self.db, 'third', 1805, task_id='a')
        work.update(self.db, 'a', third['token'], 'revision', True, 1806, digest='c' * 64)
        self.assertIsNone(work.review_claim(self.db, 'first', 1807, task_id='a'))
        self.assertIsNone(work.review_claim(self.db, 'third', 1807, task_id='a'))

    def test_digest_format(self):
        task = work.claim(self.db, 'one', 1)
        for digest in ('abc', 'g' * 64, 'a' * 63):
            with self.assertRaises(ValueError):
                work.update(self.db, task['id'], task['token'], 'done', True, 2, digest=digest)

    def test_identity_and_review_reassignment(self):
        for owner in ('keeper ', ' keeper', ''):
            with self.assertRaises(ValueError):
                work.claim(self.db, owner, 1)
            with self.assertRaises(ValueError):
                work.review_claim(self.db, owner, 1)
        task = work.claim(self.db, 'keeper', 1)
        self.assertTrue(task['token'].startswith('w_'))
        work.update(self.db, 'a', task['token'], 'done', True, 2, digest='a' * 64)
        reviewer = work.review_claim(self.db, 'reviewer', 3)
        self.assertTrue(reviewer['review_token'].startswith('r_'))
        work.review(self.db, 'a', reviewer['review_token'], 'a' * 64, 'old review', 'report', 4)
        replacement = work.review_claim(self.db, 'other', 1804)
        self.assertIsNone(replacement['review_report'])
        import json
        entries = work.history(self.db, 'a')
        self.assertEqual(entries[-2], {'scope':'ui','event':'review-report','agent':'reviewer',
                                      'message':'old review','at':4,'digest':'a'*64})
        self.assertEqual(entries[-1]['agent'], 'other')
        self.assertNotIn(task['token'], json.dumps(entries))
        self.assertNotIn(reviewer['review_token'], json.dumps(entries))
        work.review(self.db, 'a', replacement['review_token'], 'a'*64, 'fix', 'reject', 1805)
        retry = work.claim(self.db, 'next', 1806, task_id='a')
        self.assertIsNone(retry['review_report'])
        work.update(self.db, 'a', retry['token'], 'fixed', True, 1807, digest='b'*64)
        final = work.review_claim(self.db, 'final', 1808, task_id='a')
        work.review(self.db, 'a', final['review_token'], 'b'*64, 'passed', 'approve', 1809)
        notes = [(entry['agent'],entry['message'],entry['digest']) for entry in work.history(self.db, 'a') if entry['message']]
        self.assertEqual(notes, [('keeper','done','a'*64),('reviewer','old review','a'*64),('other','fix','a'*64),('next','fixed','b'*64),('final','passed','b'*64)])

    def test_clock_is_read_after_write_lock(self):
        from unittest.mock import patch
        def clock():
            self.assertTrue(self.db.in_transaction)
            return 1
        with patch.object(work.time, 'time', side_effect=clock):
            task = work.claim(self.db, 'author')
            work.update(self.db, 'a', task['token'], 'done', True, digest='a' * 64)
            reviewer = work.review_claim(self.db, 'reviewer')
            work.review(self.db, 'a', reviewer['review_token'], 'a' * 64, 'ok', 'approve')

    def test_report_extends_lease(self):
        first = work.claim(self.db, 'one', 1)
        work.update(self.db, first['id'], first['token'], 'working', now=1500)
        self.assertEqual(work.claim(self.db, 'two', 1801)['id'], 'c')

class MigrationTests(unittest.TestCase):
    def test_existing_owner_is_a_contributor(self):
        import sqlite3
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / 'old.db')
            old = sqlite3.connect(path)
            old.execute("CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL, notion_url TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ready', owner TEXT, token TEXT, reported_at REAL, report TEXT)")
            old.execute("INSERT INTO tasks VALUES ('a','A','ui','url',0,'claimed','old','token',1,NULL)")
            old.commit()
            old.close()
            db = work.connect(path)
            task = work.claim(db, 'new', 1801)
            work.update(db, 'a', task['token'], 'done', True, 1802, digest='a' * 64)
            self.assertIsNone(work.review_claim(db, 'old', 1803))
            db.close()

class ContentionTests(unittest.TestCase):
    def test_competing_connections_and_blank_report(self):
        import threading
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / 'queue.db')
            db = work.connect(path)
            db.execute("INSERT INTO tasks(id,title,scope,notion_url) VALUES ('a','A','ui','https://notion.so/a')")
            barrier = threading.Barrier(2)
            def take(owner):
                connection = work.connect(path)
                barrier.wait()
                result = work.claim(connection, owner)
                connection.close()
                return result
            results = []
            def worker(owner):
                results.append(take(owner))
            threads = [threading.Thread(target=worker, args=(owner,)) for owner in ['one', 'two']]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            claims = [result for result in results if result]
            self.assertEqual(len(claims), 1)
            with self.assertRaises(ValueError):
                work.update(db, 'a', claims[0]['token'], '   ')
            db.close()


if __name__ == '__main__':
    unittest.main()
