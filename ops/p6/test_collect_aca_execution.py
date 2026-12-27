import unittest
from collect_aca_execution import collect

JOB = "/subscriptions/12345678-1234-1234-1234-123456789abc/resourceGroups/test/providers/Microsoft.App/jobs/test-job"
START = "2026-12-01T00:00:00Z"
END = "2026-12-01T00:05:00Z"

class CollectorTests(unittest.TestCase):
    def reader(self, mismatch=False):
        def get(path):
            if "/metrics?" in path:
                return {"value":[{"name":{"value":"Executions"},"unit":"Count","timeseries":[{
                    "metadatavalues":[{"name":{"value":"executionName"},"value":"run-2" if mismatch else "run-1"}],
                    "data":[{"timeStamp":START,"total":1}]}]}]}
            if "/executions/" in path:
                return {"id":JOB+"/executions/run-1","properties":{"status":"Succeeded","template":{
                    "containers":[{"name":"gpu","image":"image","resources":{"cpu":2},"env":[{"value":"secret"}]}]}}}
            return {"id":JOB,"properties":{"workloadProfileName":"gpu"}}
        return get

    def test_observation_is_not_billable_evidence(self):
        report = collect(JOB,"run-1",START,END,self.reader())
        self.assertIsNone(report["billableGpuSeconds"])
        self.assertTrue(report["requiresIndependentAllocationEvidence"])
        self.assertNotIn("secret", str(report))

    def test_rejects_wrong_dimension_and_window(self):
        with self.assertRaises(ValueError):
            collect(JOB,"run-1",START,END,self.reader(True))
        with self.assertRaises(ValueError):
            collect(JOB,"run-1",END,START,self.reader())
        with self.assertRaises(ValueError):
            collect(JOB,"../other",START,END,self.reader())

if __name__ == "__main__":
    unittest.main()
