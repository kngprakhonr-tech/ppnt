import os
import unittest
from unittest.mock import Mock, patch

os.environ["PPNT_TESTING"] = "1"
os.environ["FIREBASE_DATABASE_URL"] = ""

import app as backend


class FirebaseStoreTests(unittest.TestCase):
    def test_reads_and_writes_state_through_firebase_when_configured(self):
        document = {"pins": [{"id": "EW-2026-ABCDEF12"}], "pendingQueue": [], "auditLog": []}
        state_ref = Mock()
        state_ref.get.return_value = document
        with patch.object(backend, "firebase_mode", return_value=True):
            with patch.object(backend, "firebase_ref", return_value=state_ref) as reference:
                self.assertEqual(backend.read_state(), document)
                updated = dict(document, auditLog=[{"action": "test"}])
                backend.write_state(updated)
        self.assertEqual(reference.call_args_list[0].args, ("app_state/current",))
        state_ref.set.assert_called_once_with(updated)

    def test_firebase_votes_use_a_transaction_to_prevent_duplicate_claims(self):
        vote_ref = Mock()
        vote_ref.transaction.side_effect = lambda update: update(None)
        with patch.object(backend, "firebase_mode", return_value=True):
            with patch.object(backend, "firebase_ref", return_value=vote_ref):
                self.assertTrue(backend.record_vote("client-0123456789012345", "EW-2026-ABCDEF12"))
        vote_ref.transaction.assert_called_once()

    def test_existing_firebase_vote_is_not_counted_again(self):
        vote_ref = Mock()
        vote_ref.transaction.side_effect = lambda update: update("already-voted")
        with patch.object(backend, "firebase_mode", return_value=True):
            with patch.object(backend, "firebase_ref", return_value=vote_ref):
                self.assertFalse(backend.record_vote("client-0123456789012345", "EW-2026-ABCDEF12"))


if __name__ == "__main__":
    unittest.main()
