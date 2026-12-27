"""Read-only ACA execution observations for independent P6 review.

This collects actual ARM and Azure Monitor responses. Execution status, requested
resources and Executions counts are NOT billable GPU seconds. No signatures,
billing receipts, starts, stops, or resource mutations are produced.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import subprocess
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

JOB = re.compile(r"/subscriptions/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft\.App/jobs/[a-z0-9-]{1,32}\Z", re.I)
EXEC = re.compile(r"[a-z0-9][a-z0-9-]{0,79}\Z")
ARM = "https://management.azure.com"
LIMIT = 2_000_000

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("UTC timestamp required")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.utcoffset() is None:
        raise ValueError("Timezone required")
    return parsed.astimezone(timezone.utc)

def collect(job_id, execution, start, end, get):
    if not JOB.fullmatch(job_id) or not EXEC.fullmatch(execution):
        raise ValueError("Exact job and execution required")
    start, end = timestamp(start), timestamp(end)
    if not 0 < (end-start).total_seconds() <= 86400:
        raise ValueError("Observation window must be at most 24 hours")
    execution_id = job_id + "/executions/" + execution
    job = get(job_id + "?api-version=2026-07-01")
    run = get(execution_id + "?api-version=2026-07-01")
    if job.get("id", "").lower() != job_id.lower() or run.get("id", "").lower() != execution_id.lower():
        raise ValueError("ARM identity mismatch")
    props = run.get("properties", {})
    template = props.get("template", {})
    containers = template.get("containers", [])
    if len(containers) != 1 or template.get("initContainers"):
        raise ValueError("Unexpected execution template")
    container = containers[0]
    resources = container.get("resources", {})
    # Never copy environment variables, secrets, or the full ARM payload.
    observed = {key: resources[key] for key in ("cpu", "memory", "ephemeralStorage") if key in resources}
    query = urlencode({
        "api-version": "2023-10-01", "metricnames": "Executions",
        "timespan": start.isoformat().replace("+00:00", "Z") + "/" + end.isoformat().replace("+00:00", "Z"),
        "interval": "PT1M", "aggregation": "Total", "ValidateDimensions": "true",
        "$filter": "executionName eq '" + execution + "'",
    })
    response = get(job_id + "/providers/Microsoft.Insights/metrics?" + query)
    series = []
    for metric in response.get("value", []):
        if metric.get("name", {}).get("value") != "Executions" or metric.get("unit") != "Count" or metric.get("errorCode") not in (None, "Success"):
            raise ValueError("Unexpected Azure metric")
        for item in metric.get("timeseries", []):
            dims = {entry["name"]["value"]: entry["value"] for entry in item.get("metadatavalues", [])}
            if dims.get("executionName") != execution:
                raise ValueError("Metric execution dimension mismatch")
            points = []
            for point in item.get("data", []):
                at = timestamp(point["timeStamp"])
                if not start <= at <= end:
                    raise ValueError("Metric timestamp outside window")
                points.append({"time": at.isoformat(), "total": point.get("total")})
            series.append({"state": dims.get("state"), "points": points})
    return {
        "kind": "aca-execution-observation-v1", "collectedAt": datetime.now(timezone.utc).isoformat(),
        "jobId": job_id, "executionId": execution_id,
        "workloadProfileName": job.get("properties", {}).get("workloadProfileName"),
        "executionStatus": props.get("status"), "startTime": props.get("startTime"),
        "endTime": props.get("endTime"), "containerName": container.get("name"),
        "image": container.get("image"), "requestedResources": observed,
        "windowStart": start.isoformat(), "windowEnd": end.isoformat(),
        "executionCountSeries": series, "billableGpuSeconds": None,
        "requiresIndependentAllocationEvidence": True,
    }

def arm_reader():
    token = subprocess.run(["az", "account", "get-access-token", "--resource", ARM + "/",
                            "--query", "accessToken", "-o", "tsv"],
                           check=True, timeout=30, capture_output=True, text=True).stdout.strip()
    if not token or len(token) > 8192 or any(c.isspace() for c in token):
        raise ValueError("Azure access token unavailable")
    opener = build_opener(ProxyHandler({}), NoRedirect())
    def get(path):
        if not path.startswith("/subscriptions/") or any(c in path for c in ("\r", "\n", "#", "\\")):
            raise ValueError("Invalid ARM path")
        request = Request(ARM + path, headers={"Authorization": "Bearer " + token}, method="GET")
        with opener.open(request, timeout=20) as response:
            data = response.read(LIMIT + 1)
            if len(data) > LIMIT:
                raise ValueError("ARM response exceeds limit")
            return json.loads(data)
    return get

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--execution", required=True)
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    report = collect(args.job_id, args.execution, args.start, args.end, arm_reader())
    payload = json.dumps(report, sort_keys=True, indent=2).encode()
    # Never overwrite a prior observation.
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as out:
        out.write(payload)
    print("Observation SHA256:", hashlib.sha256(payload).hexdigest())

if __name__ == "__main__":
    main()
