import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from launcher import Journal, decode_packet, read_work_file, read_work_output, sha
from runner import CODE_REVISION

APPROVED = {"imageDigest": "sha256:" + "a"*64, "weightsManifestSha256": "b"*64, "codeRevision": CODE_REVISION,
            "pipelineVersion": "v1", "modes": ["text"], "maxAllocatedSeconds": 120}


def packet(key):
    return json.dumps({**{k: APPROVED[k] for k in ("imageDigest", "weightsManifestSha256", "codeRevision", "pipelineVersion")},
                       "model": "LTX-2.5", "mode": "text", "prompt": "Fixture", "durationMs": 5000,
                       "aspectRatio": "16:9", "maxAllocatedSeconds": 120, "attemptKey": key, "source": None}).encode()


class JournalTests(unittest.TestCase):
    def test_resolution_is_explicitly_approved_and_forwarded(self):
        data = json.dumps({**json.loads(packet('capability:' + 'a'*64)), 'resolution': '720p'}).encode()
        with self.assertRaises(ValueError):
            decode_packet(data, None, APPROVED)
        _, runner = decode_packet(data, None, {**APPROVED, 'resolutions': ['720p']})
        self.assertEqual(runner['resolution'], '720p')

    def test_cancellation_is_digest_bound_and_fences_accepted_work(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "c"*64
            data = packet(key)
            journal = Journal(Path(directory)/"work", APPROVED, lambda *_: self.fail("Cancelled work must not start"))
            journal.submit(data, None, sha(data))
            with self.assertRaises(ValueError):
                journal.request_cancel(key, "f"*64)
            self.assertTrue(journal.request_cancel(key, sha(data)))
            self.assertTrue(journal.request_cancel(key, sha(data)))
            journal.run(key)
            self.assertEqual(journal.status(key), {"attemptKey":key,"requestSha256":sha(data),"status":"not-dispatched"})
            self.assertEqual(json.loads((journal.control_root/key.split(":")[1]/"cancel.json").read_text()), {"attemptKey":key})
            restarted = Journal(Path(directory)/"work", APPROVED, lambda *_: self.fail("Never replay"))
            self.assertEqual(restarted.status(key)["status"], "not-dispatched")
            with self.assertRaises(ValueError):
                restarted.submit(data, None, sha(data))
            other = packet("capability:" + "d"*64)
            self.assertTrue(restarted.submit(other, None, sha(other))[1])

    def test_running_cancellation_never_proves_non_dispatch(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "7"*64
            data = packet(key)
            def controller(*_):
                journal.request_cancel(key, sha(data))
                self.assertEqual(journal.status(key)["status"], "running")
                raise ValueError("Unconfirmed stop")
            journal = Journal(Path(directory)/"work", APPROVED, controller)
            journal.submit(data, None, sha(data))
            journal.run(key)
            self.assertEqual(journal.status(key)["status"], "unknown")
            with self.assertRaises(ValueError):
                journal.submit(packet("capability:"+"8"*64), None, sha(packet("capability:"+"8"*64)))

    def test_single_attempt_completion_and_duplicate(self):
        with tempfile.TemporaryDirectory() as directory:
            calls = []
            key = "capability:" + "c"*64
            def controller(work, control, seconds):
                calls.append(seconds)
                content = b"0000ftypmock"
                (work / "output.mp4").write_bytes(content)
                (work / "result.json").write_text(json.dumps({"attemptKey": key, "codeRevision": CODE_REVISION,
                    "weightsManifestSha256": APPROVED["weightsManifestSha256"], "outputSha256": sha(content), "durationMs": 5000}))
                (control / "controller-receipt.json").write_text(json.dumps({"attemptKey": key, "imageDigest": APPROVED["imageDigest"],
                    "providerRequestId": "fixture-allocation", "allocatedSeconds": 45, "allocationTerminated": True,
                    "provenanceRef": "fixture-review", "outputSha256": sha(content)}))
            journal = Journal(Path(directory) / "work", APPROVED, controller)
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
            journal = Journal(Path(directory) / "work", APPROVED, lambda *_: None)
            journal.submit(data, None, sha(data))
            journal.run(key)
            self.assertEqual(journal.status(key)["status"], "unknown")
            other = packet("capability:" + "f"*64)
            with self.assertRaises(ValueError):
                journal.submit(other, None, sha(other))
            restarted = Journal(Path(directory) / "work", APPROVED, lambda *_: self.fail("Never redispatch"))
            self.assertEqual(restarted.status(key)["status"], "unknown")
            with self.assertRaises(ValueError):
                restarted.submit(data, None, sha(data))
            with self.assertRaises(ValueError):
                restarted.output(key)

    def test_gpu_receipt_is_not_trusted_and_recorded_receipt_recovers_without_dispatch(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "9"*64
            data = packet(key)
            def controller(work, control, seconds):
                content = b"0000ftypmock"
                (work / "output.mp4").write_bytes(content)
                (work / "result.json").write_text(json.dumps({"attemptKey": key, "codeRevision": CODE_REVISION,
                    "weightsManifestSha256": APPROVED["weightsManifestSha256"], "outputSha256": sha(content), "durationMs": 5000}))
                # A GPU-side file is not a trusted allocation receipt.
                (work / "controller-receipt.json").write_text(json.dumps({"attemptKey": key, "imageDigest": APPROVED["imageDigest"],
                    "providerRequestId": "fixture-allocation", "allocatedSeconds": 45, "allocationTerminated": True,
                    "provenanceRef": "fixture-review", "outputSha256": sha(content)}))
            root = Path(directory) / "work"
            journal = Journal(root, APPROVED, controller)
            journal.submit(data, None, sha(data))
            journal.run(key)
            self.assertEqual(journal.status(key)["status"], "unknown")
            with self.assertRaises(ValueError):
                journal.recover_completed(key)
            work = root / key.split(":")[1]
            control = journal.control_root / key.split(":")[1]
            # Fixture simulates separately measured trusted terminal evidence.
            (control / "controller-receipt.json").write_bytes((work / "controller-receipt.json").read_bytes())
            restarted = Journal(root, APPROVED, lambda *_: self.fail("Never redispatch"))
            restarted.recover_recorded()
            self.assertEqual(restarted.status(key)["status"], "completed")
            self.assertEqual(restarted.output(key), b"0000ftypmock")
            self.assertFalse(restarted.recover_completed(key))

    def test_late_signed_overrun_is_accounted_without_delivery_or_replay(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "a"*64
            data = packet(key)
            approved = {**APPROVED, "allocationEvidenceKeySha256": "b"*64}
            execution_id = "/subscriptions/" + "a"*36 + "/resourceGroups/fixture/providers/Microsoft.App/jobs/job/executions/run"
            def controller(work, control, _seconds):
                output = b"0000ftypmock"
                (work / "output.mp4").write_bytes(output)
                (control / "execution.json").write_text(json.dumps({"attemptKey": key, "executionId": execution_id}))
                raise ValueError("Receipt is late")
            journal = Journal(Path(directory)/"work", approved, controller)
            journal.submit(data, None, sha(data))
            journal.run(key)
            self.assertEqual(journal.status(key)["status"], "unknown")
            proof = {"attemptKey": key, "imageDigest": APPROVED["imageDigest"],
                     "providerRequestId": execution_id, "allocatedSeconds": 135,
                     "allocationTerminated": True, "provenanceRef": "signed-allocation:" + "c"*64,
                     "outputSha256": sha(b"0000ftypmock")}
            with patch("launcher.allocation_receipt", return_value={**proof, "allocatedSeconds": 120}):
                with self.assertRaises(ValueError):
                    journal.recover_overrun(key)
            with patch("launcher.allocation_receipt", return_value=proof):
                self.assertTrue(journal.recover_overrun(key))
                self.assertFalse(journal.recover_overrun(key))
            result = journal.status(key)
            self.assertEqual(result["status"], "terminated")
            self.assertEqual(result["evidence"]["allocatedSeconds"], 135)
            self.assertEqual(result["evidence"]["outcome"], "no-delivery")
            self.assertEqual(result["requestSha256"], sha(data))
            with self.assertRaises(ValueError):
                journal.output(key)
            with self.assertRaises(ValueError):
                journal.submit(data, None, sha(data))

    def test_gpu_work_reads_reject_links_special_and_oversize_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            work = root / ("a" * 64)
            work.mkdir()
            outside = root / "outside"
            outside.mkdir()
            (outside / "output.mp4").write_bytes(b"0000ftypmock")
            output = work / "output.mp4"
            output.symlink_to(outside / "output.mp4")
            with self.assertRaises((OSError, ValueError)):
                read_work_output(work)
            output.unlink()
            os.link(outside / "output.mp4", output)
            with self.assertRaises(ValueError):
                read_work_output(work)
            output.unlink()
            os.mkfifo(output)
            with self.assertRaises(ValueError):
                read_work_output(work)
            output.unlink()
            (work / "result.json").write_bytes(b"x" * 8001)
            with self.assertRaises(ValueError):
                read_work_file(work, "result.json", 8000)
            work.rename(root / "old")
            work.symlink_to(outside, target_is_directory=True)
            with self.assertRaises((OSError, ValueError)):
                read_work_output(work)

    def test_restart_does_not_dispatch_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            key = "capability:" + "a"*64
            data = packet(key)
            journal = Journal(Path(directory) / "work", APPROVED, lambda *_: self.fail("Never dispatch"))
            journal.submit(data, None, sha(data))
            restarted = Journal(Path(directory) / "work", APPROVED, lambda *_: self.fail("Never replay"))
            self.assertEqual(restarted.status(key)["status"], "unknown")
            restarted.run(key)

if __name__ == "__main__":
    unittest.main()
