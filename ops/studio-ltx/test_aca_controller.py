import json
from pathlib import Path
import tempfile
import unittest

from aca_controller import json_digest, run
from runner import CODE_REVISION, digest

JOB="/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/jobs/ltx"
ENV="/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/managedEnvironments/fixture"
IMAGE="fixture.azurecr.io/ltx@sha256:"+"a"*64
ATTEMPT="capability:"+"b"*64
NAME="ltx-test"
EXECUTION=JOB+"/executions/"+NAME
WEIGHTS="c"*64


def fixture(root):
    work=Path(root)/"work"/ATTEMPT.split(":")[1]
    control=Path(root)/"control"/ATTEMPT.split(":")[1]
    work.mkdir(parents=True)
    control.mkdir(parents=True)
    (control/"request.json").write_text(json.dumps({"attemptKey":ATTEMPT,"codeRevision":CODE_REVISION,"weightsManifestSha256":WEIGHTS}))
    (control/"allocation.json").write_text(json.dumps({"attemptKey":ATTEMPT,"imageDigest":IMAGE.split("@")[1],"pipelineVersion":"v1","maxAllocatedSeconds":120}))
    (work/"output.mp4").write_bytes(b"0000ftypmock")
    output_hash=digest(work/"output.mp4")
    (work/"result.json").write_text(json.dumps({"attemptKey":ATTEMPT,"outputSha256":output_hash}))
    configuration={"triggerType":"Manual","replicaRetryLimit":0,"replicaTimeout":120,"manualTriggerConfig":{"parallelism":1,"replicaCompletionCount":1}}
    template={"containers":[{"name":"ltx","image":IMAGE,"env":[]}]}
    job={"id":JOB,"properties":{"environmentId":ENV,"workloadProfileName":"approved-a100","provisioningState":"Succeeded","configuration":configuration,"template":template}}
    config={"jobId":JOB,"environmentId":ENV,"workloadProfileName":"approved-a100","containerName":"ltx","image":IMAGE,
            "imageDigest":IMAGE.split("@")[1],"pipelineVersion":"v1","weightsManifestSha256":WEIGHTS,"maxAllocatedSeconds":120,
            "jobSpecSha256":json_digest({"configuration":configuration,"template":template,"identity":None})}
    class FakeArm:
        calls=[]
        start_status=200
        busy=False
        visible=False
        mismatched=False
        status="Succeeded"
        def row(self,status):
            return {"name":NAME,"id":EXECUTION,"properties":{"status":status,"template":{"containers":[{"name":"ltx","image":IMAGE,"env":[{"name":"MKETY_LTX_ATTEMPT","value":"capability:"+"f"*64 if self.mismatched else ATTEMPT}]}]}}}
        def call(self,method,path,body=None):
            self.calls.append((method,path,body))
            if path==JOB:return 200,job
            if path==JOB+"/executions":return 200,{"value":[self.row("Running")] if self.busy else [self.row(self.status)] if self.visible and any(c[1]==JOB+"/start" for c in self.calls) else []}
            if path==JOB+"/start":return self.start_status,{"name":NAME,"id":EXECUTION}
            if path==EXECUTION:return 200,self.row(self.status)
            if path==EXECUTION+"/stop":return 202,None
            raise AssertionError(path)
    arm=FakeArm()
    def measured(execution,attempt,sha):
        return {"attemptKey":attempt,"imageDigest":config["imageDigest"],"providerRequestId":execution,"allocatedSeconds":45,
                "allocationTerminated":True,"provenanceRef":"reviewed-meter","outputSha256":sha}
    return work,control,config,arm,measured,job


class ControllerTests(unittest.TestCase):
    def test_exact_job_starts_once_and_requires_separate_meter(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            run(work,control,config,arm,measured)
            receipt=json.loads((control/"controller-receipt.json").read_text())
            self.assertEqual(receipt["allocatedSeconds"],45)
            starts=[call for call in arm.calls if call[1].endswith("/start")]
            self.assertEqual(len(starts),1)
            self.assertEqual(starts[0][2]["containers"][0]["env"],[{"name":"MKETY_LTX_ATTEMPT","value":ATTEMPT}])
            with self.assertRaises(ValueError):run(work,control,config,arm,measured)
            self.assertEqual(len([c for c in arm.calls if c[1].endswith("/start")]),1)

    def test_busy_or_changed_job_never_starts(self):
        for mode in ("busy","changed"):
            with tempfile.TemporaryDirectory() as root:
                work,control,config,arm,measured,job=fixture(root)
                if mode=="busy":arm.busy=True
                else:job["properties"]["configuration"]["replicaRetryLimit"]=1
                with self.assertRaises(ValueError):run(work,control,config,arm,measured)
                self.assertFalse(any(c[0]=="POST" for c in arm.calls))

    def test_async_start_resolves_only_exact_attempt(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            arm.start_status=202
            arm.visible=True
            run(work,control,config,arm,measured)
            self.assertEqual(len([c for c in arm.calls if c[1].endswith("/start")]),1)
            self.assertTrue((control/"controller-receipt.json").exists())
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            arm.start_status=202
            arm.visible=True
            arm.mismatched=True
            arm.status="Running"
            with self.assertRaises(ValueError):run(work,control,config,arm,measured)
            self.assertFalse((control/"controller-receipt.json").exists())
            self.assertFalse(any(c[1].endswith("/stop") for c in arm.calls))

    def test_202_or_missing_meter_is_not_a_receipt(self):
        for mode in ("async","meter"):
            with tempfile.TemporaryDirectory() as root:
                work,control,config,arm,measured,_=fixture(root)
                if mode=="async":arm.start_status=202
                else:measured=lambda *_: {}
                ticks=iter([0,121])
                with self.assertRaises(ValueError):run(work,control,config,arm,measured,clock=(lambda:next(ticks)) if mode=="async" else __import__("time").monotonic)
                self.assertTrue((control/"dispatch.json").exists())
                self.assertFalse((control/"controller-receipt.json").exists())

    def test_gpu_output_symlink_does_not_reach_meter(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,_,_=fixture(root)
            outside=Path(root)/"outside.mp4"
            (work/"output.mp4").rename(outside)
            (work/"output.mp4").symlink_to(outside)
            with self.assertRaises((OSError, ValueError)):
                run(work,control,config,arm,lambda *_:self.fail("Untrusted output reached meter"))
            self.assertFalse((control/"controller-receipt.json").exists())

    def test_mismatched_execution_is_never_stopped(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            arm.mismatched=True
            arm.status="Running"
            with self.assertRaises(ValueError):run(work,control,config,arm,measured)
            self.assertFalse(any(c[1].endswith("/stop") for c in arm.calls))

    def test_cancellation_before_dispatch_and_during_execution(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            (control/"cancel.json").write_text(json.dumps({"attemptKey":ATTEMPT}))
            with self.assertRaises(ValueError):run(work,control,config,arm,measured)
            self.assertFalse(any(c[0]=="POST" for c in arm.calls))
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            arm.status="Running"
            call=arm.call
            def cancel_on_start(method,path,body=None):
                response=call(method,path,body)
                if path==JOB+"/start":
                    (control/"cancel.json").write_text(json.dumps({"attemptKey":ATTEMPT}))
                return response
            arm.call=cancel_on_start
            with self.assertRaises(ValueError):run(work,control,config,arm,measured)
            self.assertIn(("POST",EXECUTION+"/stop",None),arm.calls)
            self.assertFalse((control/"controller-receipt.json").exists())

    def test_exact_execution_stop_on_deadline(self):
        with tempfile.TemporaryDirectory() as root:
            work,control,config,arm,measured,_=fixture(root)
            arm.status="Running"
            ticks=iter([0,0,121])
            with self.assertRaises(ValueError):run(work,control,config,arm,measured,sleep=lambda _:None,clock=lambda:next(ticks))
            self.assertIn(("POST",EXECUTION+"/stop",None),arm.calls)
            self.assertFalse((control/"controller-receipt.json").exists())


if __name__=="__main__":
    unittest.main()
