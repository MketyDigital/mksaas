import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from independent_evidence import allocation_receipt, review_verdict, sha, terminal_receipt

EXECUTION="/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/jobs/fixture/executions/fixture-a"
ATTEMPT="capability:"+"a"*64
IMAGE="sha256:"+"b"*64

class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root=Path(self.directory.name)
        self.key=self.root/"private.pem"
        self.public=self.root/"public.pem"
        subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(self.key)],check=True,capture_output=True)
        subprocess.run(["openssl","pkey","-in",str(self.key),"-pubout","-out",str(self.public)],check=True,capture_output=True)
        self.pin=sha(self.public.read_bytes())

    def sign(self,name,value):
        data=self.root/(name+".json")
        data.write_text(json.dumps(value))
        subprocess.run(["openssl","pkeyutl","-sign","-inkey",str(self.key),"-rawin","-in",str(data),"-out",str(self.root/(name+".sig"))],
                       check=True,capture_output=True)

    def test_exact_measured_allocation_and_tamper(self):
        value={"kind":"provider-allocation-v1","attemptKey":ATTEMPT,"imageDigest":IMAGE,"providerRequestId":EXECUTION,
               "allocatedSeconds":47,"allocationTerminated":True,"outputSha256":"c"*64,"sourceEvidenceRef":"fixture-provider-record"}
        self.sign(ATTEMPT.split(":")[1],value)
        receipt=allocation_receipt(self.root,self.public,self.pin,EXECUTION,ATTEMPT,"c"*64,IMAGE)
        self.assertEqual(receipt["allocatedSeconds"],47)
        with self.assertRaises(ValueError):
            allocation_receipt(self.root,self.public,self.pin,EXECUTION+"-other",ATTEMPT,"c"*64,IMAGE)
        value["allocatedSeconds"]=1
        (self.root/(ATTEMPT.split(":")[1]+".json")).write_text(json.dumps(value))
        with self.assertRaises(subprocess.CalledProcessError):
            allocation_receipt(self.root,self.public,self.pin,EXECUTION,ATTEMPT,"c"*64,IMAGE)

    def test_terminal_no_delivery_and_review_independent_identity(self):
        value={"kind":"provider-terminal-v1","attemptKey":ATTEMPT,"imageDigest":IMAGE,"providerRequestId":EXECUTION,
               "allocatedSeconds":150,"allocationTerminated":True,"requestSha256":"c"*64,
               "outcome":"no-delivery","sourceEvidenceRef":"fixture-provider-record"}
        self.sign(ATTEMPT.split(":")[1],value)
        self.assertEqual(terminal_receipt(self.root,self.public,self.pin,ATTEMPT,"c"*64,EXECUTION,IMAGE)["allocatedSeconds"],150)
        work=self.root/"work";work.mkdir()
        (work/"review.json").write_text('{"mode":"text"}')
        (work/"output.mp4").write_bytes(b"synthetic")
        request_hash=sha((work/"review.json").read_bytes())
        verdict={"kind":"independent-content-review-v1","sourceEvidenceRef":"fixture-review","requestSha256":request_hash,
                 "outputSha256":sha(b"synthetic"),"reviewId":"fixture","safety":"passed","provenance":"passed"}
        self.sign(request_hash,verdict)
        self.assertEqual(review_verdict(work,self.root,self.public,self.pin)["reviewId"],"fixture")
        (work/"output.mp4").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            review_verdict(work,self.root,self.public,self.pin)

if __name__=="__main__":
    unittest.main()
