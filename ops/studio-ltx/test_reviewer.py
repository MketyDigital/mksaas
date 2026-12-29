import json
import unittest

from reviewer import review, sha
from runner import CODE_REVISION

APPROVED = {"imageDigest":"sha256:"+"a"*64,"weightsManifestSha256":"b"*64,"codeRevision":CODE_REVISION,
            "pipelineVersion":"v1","modes":["text","video"],"maxAllocatedSeconds":120}
OUTPUT=b"0000ftypmock"
SOURCE=b"0000ftypsource"


def packet(mode="text"):
    identity={key:APPROVED[key] for key in ("imageDigest","weightsManifestSha256","codeRevision","pipelineVersion")}
    return {**identity,"model":"LTX-2.5","mode":mode,"prompt":"Fixture","durationMs":5000,"aspectRatio":"16:9",
            "maxAllocatedSeconds":120,"source":None if mode=="text" else {"sha256":sha(SOURCE),"contentType":"video/mp4"},
            "evidence":{**identity,"providerRequestId":"fixture","allocatedSeconds":45,"durationMs":5000,
                        "outputSha256":sha(OUTPUT),"provenanceRef":"reviewed"}}


def verdict(payload,mode="text"):
    result={"requestSha256":sha(payload),"outputSha256":sha(OUTPUT),"reviewId":"review-1","safety":"passed","provenance":"passed"}
    if mode=="video":
        result["fidelity"]={"sourceSha256":sha(SOURCE),"outputSha256":sha(OUTPUT),"outputDurationMs":5000,"reviewId":"review-1",
                            "motion":"passed","facts":"passed","timing":"passed"}
    return result


class ReviewTests(unittest.TestCase):
    def test_resolution_requires_approval_and_verified_dimensions(self):
        from unittest.mock import patch
        data = {**packet(), "resolution": "720p"}
        payload = json.dumps(data).encode()
        approved = {**APPROVED, "resolutions": ["720p"]}
        expected = verdict(payload)
        with self.assertRaises(ValueError):
            review(payload, OUTPUT, None, sha(payload), APPROVED, lambda _: expected, check=lambda *_:None)
        with patch("reviewer.probe", return_value={"format":{"duration":"5.0"},"streams":[{"codec_type":"video","width":1024,"height":576}]}):
            with self.assertRaises(ValueError):
                review(payload, OUTPUT, None, sha(payload), approved, lambda _: self.fail("Must not review wrong resolution"))
        with patch("reviewer.assess_media"), patch("reviewer.probe", return_value={"format":{"duration":"5.0"},"streams":[{"codec_type":"video","width":1280,"height":720}]}):
            self.assertEqual(review(payload, OUTPUT, None, sha(payload), approved, lambda _:expected), {**expected, "resolution":"720p"})

    def test_requires_independent_positive_verdict_and_verified_bytes(self):
        payload=json.dumps(packet()).encode()
        expected=verdict(payload)
        def evaluate(work):
            self.assertEqual((work/"review.json").read_bytes(),payload)
            self.assertEqual((work/"output.mp4").read_bytes(),OUTPUT)
            return expected
        self.assertEqual(review(payload,OUTPUT,None,sha(payload),APPROVED,evaluate,check=lambda *_:None),expected)
        for invalid in [{}, {**expected,"safety":"failed"}, {**expected,"requestSha256":"c"*64}, {**expected,"provenance":"failed"}]:
            with self.assertRaises(ValueError):
                review(payload,OUTPUT,None,sha(payload),APPROVED,lambda _:invalid,check=lambda *_:None)
        with self.assertRaises(ValueError):
            review(payload,b"0000ftypfake",None,sha(payload),APPROVED,lambda _:self.fail("Must not evaluate tampered bytes"),check=lambda *_:None)

    def test_video_source_and_fidelity_are_mandatory(self):
        payload=json.dumps(packet("video")).encode()
        expected=verdict(payload,"video")
        self.assertEqual(review(payload,OUTPUT,SOURCE,sha(payload),APPROVED,lambda _:expected,check=lambda *_:None),expected)
        with self.assertRaises(ValueError):
            review(payload,OUTPUT,None,sha(payload),APPROVED,lambda _:self.fail("Missing source"),check=lambda *_:None)
        with self.assertRaises(ValueError):
            review(payload,OUTPUT,SOURCE,sha(payload),APPROVED,lambda _:verdict(payload),check=lambda *_:None)
        with self.assertRaises(ValueError):
            review(payload,OUTPUT,SOURCE,sha(payload),APPROVED,lambda _:{**expected,"fidelity":{**expected["fidelity"],"facts":"failed"}},check=lambda *_:None)

    def test_inbox_rejects_changed_source_and_symlink(self):
        import tempfile
        from pathlib import Path
        from reviewer import stage_signed_review
        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory() as inbox:
            folder = Path(work)
            (folder / 'review.json').write_bytes(json.dumps(packet('video')).encode())
            (folder / 'output.mp4').write_bytes(OUTPUT)
            (folder / 'source.mp4').write_bytes(SOURCE)
            target = stage_signed_review(folder, inbox)
            self.assertEqual(stage_signed_review(folder, inbox), target)
            (target / 'source.mp4').write_bytes(b'changed')
            with self.assertRaises(ValueError):
                stage_signed_review(folder, inbox)
            (target / 'source.mp4').unlink()
            (target / 'source.mp4').symlink_to(folder / 'source.mp4')
            with self.assertRaises(ValueError):
                stage_signed_review(folder, inbox)

    def test_detects_mutation_by_evaluator(self):
        payload=json.dumps(packet()).encode()
        def evaluate(work):
            (work/"output.mp4").write_bytes(b"0000ftypchanged")
            return verdict(payload)
        with self.assertRaises(ValueError):
            review(payload,OUTPUT,None,sha(payload),APPROVED,evaluate,check=lambda *_:None)


if __name__=="__main__":
    unittest.main()
