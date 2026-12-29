import unittest
from reconcile_exact_gpu_meter import reconcile

class MeterTests(unittest.TestCase):
    def test_exact_execution_only(self):
        execution="/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/jobs/fixture/executions/fixture-a"
        record={"kind":"exact-provider-gpu-meter-v1","attemptKey":"capability:"+"a"*64,"providerRequestId":execution,
                "imageDigest":"sha256:"+"b"*64,"allocatedSeconds":47,"allocationTerminated":True,
                "sourceEvidenceRef":"fixture","outcome":"completed","artifactSha256":"c"*64}
        observed={"kind":"aca-execution-observation-v1","executionId":execution,"executionStatus":"Succeeded",
                  "image":"fixture@"+record["imageDigest"],"startTime":"2026-12-27T09:00:00Z","endTime":"2026-12-27T09:05:00Z"}
        self.assertEqual(reconcile(record,observed)["allocatedSeconds"],47)
        for change in ({"executionId":execution+"-other"},{"executionStatus":"Running"},{"image":"fixture:latest"}):
            with self.assertRaises(ValueError):
                reconcile(record,observed|change)
        with self.assertRaises(ValueError):
            reconcile(record|{"allocatedSeconds":None},observed)
        self.assertEqual(reconcile(record|{"outcome":"no-delivery"},observed|{"executionStatus":"Failed"})["kind"],"provider-terminal-v1")

if __name__=="__main__":
    unittest.main()
