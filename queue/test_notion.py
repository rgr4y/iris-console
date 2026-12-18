import unittest
import queue
import notion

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
            queue.update(db, 'abc', claimed['token'], 'done', True, 101)
        self.assertEqual(db.execute('SELECT status FROM tasks').fetchone()['status'], 'withdrawn')
        db.close()

if __name__ == '__main__':
    unittest.main()

class ScopeChangeTests(unittest.TestCase):
    def test_changed_scope_fences_claim(self):
        db = queue.connect(':memory:')
        notion.reconcile(db, [notion.convert(page())])
        claim = queue.claim(db, 'one', 100)
        notion.reconcile(db, [notion.convert(page(scope='api'))])
        with self.assertRaises(ValueError):
            queue.update(db, 'abc', claim['token'], 'old', now=101)
        self.assertEqual(queue.claim(db, 'two', 101)['scope'], 'api')
