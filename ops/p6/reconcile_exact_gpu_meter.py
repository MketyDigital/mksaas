"""Reconcile an independently signed, exact provider meter record with ARM.
This does not manufacture allocated seconds from execution wall time or
aggregate cost. The original exact-execution record must be supplied by a
reviewed independent allocation authority.
"""
import argparse
import json
from pathlib import Path
import os
import re
import subprocess
import tempfile
from datetime import datetime, timezone

from collect_aca_execution import arm_reader, collect
from independent_evidence import ATTEMPT, EXECUTION, HASH, read_file, require, sha, signed_json

def reconcile(record, observation):
    required={"kind","attemptKey","providerRequestId","imageDigest","allocatedSeconds",
              "allocationTerminated","sourceEvidenceRef","outcome","artifactSha256"}
    require(isinstance(record,dict) and set(record)==required and record["kind"]=="exact-provider-gpu-meter-v1","Invalid exact meter record")
    require(ATTEMPT.fullmatch(record["attemptKey"]) and EXECUTION.fullmatch(record["providerRequestId"]) and
            re.fullmatch(r"sha256:[a-f0-9]{64}",record["imageDigest"]) and HASH.fullmatch(record["artifactSha256"]) and
            type(record["allocatedSeconds"]) is int and 1<=record["allocatedSeconds"]<=86400 and
            record["allocationTerminated"] is True and record["outcome"] in {"completed","no-delivery"} and
            isinstance(record["sourceEvidenceRef"],str) and 1<=len(record["sourceEvidenceRef"])<=200,"Invalid provider meter")
    require(observation.get("kind")=="aca-execution-observation-v1" and observation.get("executionId")==record["providerRequestId"] and
            observation.get("executionStatus") in {"Succeeded","Failed","Stopped","Canceled"} and
            isinstance(observation.get("image"),str) and observation["image"].endswith("@"+record["imageDigest"]) and
            observation.get("startTime") and observation.get("endTime"),"Exact terminal ARM execution unavailable")
    if record["outcome"]=="completed":
        require(observation["executionStatus"]=="Succeeded","Output completion not established")
    fields={k:record[k] for k in ("attemptKey","providerRequestId","imageDigest","allocatedSeconds","allocationTerminated")}
    if record["outcome"]=="completed":
        return fields|{"kind":"provider-allocation-v1","outputSha256":record["artifactSha256"]}
    return fields|{"kind":"provider-terminal-v1","requestSha256":record["artifactSha256"],"outcome":"no-delivery"}

def main():
    require(os.environ.get("MKETY_LTX_METER_RECONCILIATION_ENABLED")=="true","Meter reconciliation disabled")
    parser=argparse.ArgumentParser()
    parser.add_argument("--evidence-root",required=True)
    parser.add_argument("--attempt",required=True)
    parser.add_argument("--public-key",required=True)
    parser.add_argument("--start",required=True)
    parser.add_argument("--end",required=True)
    parser.add_argument("--output",required=True)
    args=parser.parse_args()
    require(ATTEMPT.fullmatch(args.attempt),"Invalid attempt")
    record, digest=signed_json(args.evidence_root,args.attempt.split(":")[1],args.public_key,os.environ.get("MKETY_LTX_EXACT_METER_KEY_SHA256",""))
    require(record.get("attemptKey")==args.attempt and EXECUTION.fullmatch(record.get("providerRequestId","")),"Wrong meter attempt")
    job,execution=record["providerRequestId"].rsplit("/executions/",1)
    observation=collect(job,execution,args.start,args.end,arm_reader())
    receipt=reconcile(record,observation)
    receipt["sourceEvidenceRef"]="exact-meter:"+digest
    # Output is a candidate for independent receipt signing, not a signed
    # runtime receipt. Keep ARM observation and original record for audit.
    result={"receipt":receipt,"meterRecordSha256":digest,"observation":observation}
    fd=os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"wb") as out:
        out.write(json.dumps(result,sort_keys=True,separators=(",",":")).encode())
    print("Exact meter reconciliation candidate recorded.")

if __name__=="__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Exact meter reconciliation unavailable; allocation remains held.") from None
