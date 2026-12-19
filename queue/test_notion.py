import unittest
import queue
import notion
import pull

def prop(value, kind='rich_text'):
    return {'type': kind, kind: [{'plain_text': value}]}

def page(status='Ready', scope='ui'):
    return {'id':'abc','url':'https://notion.so/abc','properties':{
        'Name':prop('Title', 'title'), 'Story key':prop('S-1'),
        'Agent scope':prop(scope), 'Status':{'status':{'name':status}},
        'Priority':{'select':{'name':'P1'}}}}

class NotionTests(unittest.TestCase):
    def test_opt_in(self):
        self.assertIsNone(notion.convert(page(scope='')))
        self.assertIsNone(notion.convert(page(status='Building')))
        self.assertEqual(notion.convert(page())['priority'], 2)

    def test_reconcile_withdraws_and_fences(self):
        db = queue.connect(':memory:')
        task = notion.convert(page())
        notion.reconcile(db, [task])
        claimed = queue.claim(db, 'agent', 100)
        notion.reconcile(db, [])
        with self.assertRaises(ValueError):
            queue.update(db, 'abc', claimed['token'], 'done', True, 101, digest='a' * 64)
        self.assertEqual(db.execute('SELECT status FROM tasks').fetchone()['status'], 'withdrawn')
        db.close()

class ScopeChangeTests(unittest.TestCase):
    def test_changed_scope_fences_claim(self):
        db = queue.connect(':memory:')
        notion.reconcile(db, [notion.convert(page())])
        claim = queue.claim(db, 'one', 100)
        notion.reconcile(db, [notion.convert(page(scope='api'))])
        with self.assertRaises(ValueError):
            queue.update(db, 'abc', claim['token'], 'old', now=101)
        self.assertEqual(queue.claim(db, 'two', 101)['scope'], 'api')
        db.close()


class QueryTests(unittest.TestCase):
    def test_delayed_ready_page_aborts_import(self):
        identity = '12345678-1234-1234-1234-123456789abc'
        result = {'has_more': False, 'data_source_ids': [notion.SOURCE], 'results': []}
        with self.assertRaisesRegex(ValueError, 'Expected Ready pages missing'):
            pull.normalize(result, [identity])
        row = {'url': 'https://app.notion.com/p/' + identity.replace('-', ''),
               'Name': 'Claimable task', 'Agent scope': 'queue', 'Priority': 'P1',
               'Story key': 'IRIS-XYZ', 'Status': 'Ready'}
        result['results'] = [row]
        self.assertEqual(pull.normalize(result, [identity])[0]['id'], identity)
        for invalid in ({'has_more': True}, {'data_source_ids': ['wrong']}):
            with self.assertRaises(ValueError):
                pull.normalize({**result, **invalid})

    def test_repeated_page_rolls_back_reconciliation(self):
        db = queue.connect(':memory:')
        self.addCleanup(db.close)
        task = notion.convert(page())
        notion.reconcile(db, [task])
        held = queue.claim(db, 'Alex', now=1)
        moved = {**task, 'scope': 'different'}
        with self.assertRaisesRegex(ValueError, 'duplicate story ID'):
            notion.reconcile(db, [moved, moved])
        queue.update(db, task['id'], held['token'], 'still held', now=2)


if __name__ == '__main__':
    unittest.main()
