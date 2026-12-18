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
            work.update(self.db, 'a', first['token'], 'old', True, 1901)
        work.update(self.db, 'a', replacement['token'], 'done', True, 1901)
        self.assertEqual(work.claim(self.db, 'four', 1901)['id'], 'b')

    def test_report_extends_lease(self):
        first = work.claim(self.db, 'one', 1)
        work.update(self.db, first['id'], first['token'], 'working', now=1500)
        self.assertEqual(work.claim(self.db, 'two', 1801)['id'], 'c')

if __name__ == '__main__':
    unittest.main()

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
