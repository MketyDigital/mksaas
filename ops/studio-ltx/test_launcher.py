import json
from pathlib import Path
import tempfile
import unittest

from launcher import Journal, sha
from runner import CODE_REVISION

APPROVED = {"imageDigest": "sha256:" + "a"*64, "weightsManifestSha256": "b"*64, "codeRevision": CODE_REVISION,
            "pipelineVersion": "v1", "modes": ["text"], "maxAllocatedSeconds": 120}


def packet(key):
    return json.dumps({**{k: APPROVED[k] for k in ("imageDigest", "weightsManifestSha256", "codeRevision", "pipelineVersion")},
                       "model": "LTX-2.5", "mode": "text", "prompt": "Fixture", "durationMs": 5000,
                       "aspectRatio": "16:9", "maxAllocatedSeconds": 120, "attemptKey": key, "source": None}).encode()


class JournalTests(unittest.TestCase):
    def test_single_attempt_completion_and_duplicate(self):
        with tempfile.TemporaryDirectory() as directory:
            calls = []
            key = "capability:" + "c"*64
            def controller(work, seconds):
                calls.append(seconds)
                content = b"0000ftypmock"
                (work / "output.mp4").write_bytes(content)
                (work / "result.json").write_text(json.dumps({"attemptKey": key, "codeRevision": CODE_REVISION,
                    "weightsManifestSha256": APPROVED["weightsManifestSha256"], "outputSha256": sha(content), "durationMs": 5000}))
                (work / "controller-receipt.json").write_text(json.dumps({"attemptKey": key, "imageDigest": APPROVED["imageDigest"],
                    "providerRequestId": "fixture-allocation", "allocatedSeconds": 45, "allocationTerminated": True,
                    "provenanceRef": "fixture-review", "outputSha256": sha(content)}))
            journal = Journal(directory, APPROVED, controller)
            data = packet(key)
            self.assertTrue(journal.submit(data, None, sha(data))[1])
            self.assertFalse(journal.submit(data, None, sha(data))[1])
            other = packet("capability:" + "d"*64)
            with self.assertRaises(ValueError):
                journal.submit(other, None, sha(other))
            journal.run(key)
            journal.run(key)
            self.assertEqual(calls, [120])
            self.assertEqual(journal.status(key)["evidence"]["allocatedSeconds"], 45)
            self.assertEqual(journal.output(key), b"0000ftypmock")
            self.assertFalse(journal.submit(data, None, sha(data))[1])
            self.assertTrue(journal.submit(other, None, sha(other))[1])

    def test_crash_or_missing_receipt_holds_capacity(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "e"*64
            data = packet(key)
            journal = Journal(directory, APPROVED, lambda *_: None)
            journal.submit(data, None, sha(data))
            journal.run(key)
            self.assertEqual(journal.status(key)["status"], "unknown")
            other = packet("capability:" + "f"*64)
            with self.assertRaises(ValueError):
                journal.submit(other, None, sha(other))
            restarted = Journal(directory, APPROVED, lambda *_: self.fail("Never redispatch"))
            self.assertEqual(restarted.status(key)["status"], "unknown")
            with self.assertRaises(ValueError):
                restarted.submit(data, None, sha(data))
            with self.assertRaises(ValueError):
                restarted.output(key)

    def test_restart_does_not_dispatch_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "a"*64
            data = packet(key)
            journal = Journal(directory, APPROVED, lambda *_: self.fail("Never dispatch"))
            journal.submit(data, None, sha(data))
            restarted = Journal(directory, APPROVED, lambda *_: self.fail("Never replay"))
            self.assertEqual(restarted.status(key)["status"], "unknown")
            restarted.run(key)

if __name__ == "__main__":
    unittest.main()
