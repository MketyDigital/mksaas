import csv
from datetime import date
from pathlib import Path
import tempfile
import unittest

from supplier_cost_report import FIELDS, report

RESOURCE="/subscriptions/"+"a"*36+"/resourcegroups/fixture/providers/microsoft.app/jobs/fixture"

class CostReport(unittest.TestCase):
    def test_exact_aggregate_adjustments_scope_and_repeatability(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"export.csv"
            with path.open("w",newline="") as f:
                writer=csv.writer(f)
                writer.writerow(FIELDS)
                writer.writerow([RESOURCE,"meter","2026-12-01","1.25","seconds","0.1","0.125","USD","Usage"])
                writer.writerow([RESOURCE,"meter","2026-12-02","-0.25","seconds","0.1","-0.025","USD","Refund"])
                writer.writerow([RESOURCE,"meter","2026-12-02","1","seconds","0.2","0.2","EUR","Usage"])
                writer.writerow([RESOURCE+"-other","meter","2026-12-02","1","seconds","999","999","USD","Usage"])
            args=(path,[RESOURCE],date(2026,12,1),date(2027,1,1))
            result=report(*args)
            self.assertEqual(result["totalsByCurrency"],{"EUR":"0.2","USD":"0.100"})
            self.assertEqual(result["excludedRows"],1)
            self.assertEqual(report(*args),result)
            with self.assertRaises(ValueError):
                report(path,[RESOURCE],date(2026,12,3),date(2027,1,1))

if __name__=="__main__":
    unittest.main()
