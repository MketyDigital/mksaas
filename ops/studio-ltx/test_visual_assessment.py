import json
from pathlib import Path
import tempfile
import unittest

from test_reviewer import APPROVED, OUTPUT, SOURCE, packet
from visual_assessment import assess

class AssessmentTests(unittest.TestCase):
    def test_real_response_boundary_not_delivery_verdict(self):
        settings={"endpoint":"https://fixture.openai.azure.com","deployment":"reviewer","model":"fixture-model",
                  "apiVersion":"2024-10-21","approvalSha256":"a"*64}
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"review.json").write_text(json.dumps(packet("video")))
            (root/"output.mp4").write_bytes(OUTPUT)
            (root/"source.mp4").write_bytes(SOURCE)
            def sampler(*args):
                return [{"atMs":100,"jpeg":b"\xff\xd8\xff\xd9"}]
            calls=[]
            def call(config,body):
                calls.append(body)
                self.assertEqual(config,settings)
                self.assertEqual(sum(p["type"]=="image_url" for p in body["messages"][1]["content"]),2)
                return {"model":"fixture-model","id":"fixture-response",
                        "choices":[{"finish_reason":"stop","message":{"content":json.dumps({
                        "visualSafety":"pass","promptConsistency":"pass","motion":"uncertain",
                        "visibleFacts":"pass","apparentTiming":"pass"})}}]}
            result=assess(root,APPROVED,settings,call,sampler=sampler,check=lambda *_:None)
            self.assertTrue(result["requiresFullIndependentReview"])
            self.assertFalse(result["audioReviewed"])
            self.assertNotIn("safety",result)
            self.assertEqual(result["assessment"]["motion"],"uncertain")
            self.assertEqual(len(calls),1)
            def wrong_model(config,body):
                return call(config,body)|{"model":"wrong"}
            with self.assertRaises(ValueError):
                assess(root,APPROVED,settings,wrong_model,sampler=sampler,check=lambda *_:None)
            (root/"source.mp4").write_bytes(b"tampered")
            with self.assertRaises(ValueError):
                assess(root,APPROVED,settings,lambda *_:self.fail("Tampered input must not call model"),sampler=sampler,check=lambda *_:None)

if __name__=="__main__":
    unittest.main()
