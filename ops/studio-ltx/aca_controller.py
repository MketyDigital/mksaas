"""Azure Container Apps manual Job controller candidate.

Never creates or updates resources. Requires a separately accepted, dedicated
job and a trusted allocation-evidence reader. ARM terminal state is not a
billable GPU meter or proof that all allocation charges have stopped.
"""
import copy
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler

from launcher import atomic_json, read_work_file, read_work_output, sha
from independent_evidence import allocation_receipt
from runner import CODE_REVISION, digest, json_file, require

API = "2026-07-01"
ARM = "https://management.azure.com"
JOB = re.compile(r"/subscriptions/[a-fA-F0-9-]{36}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft.App/jobs/[a-z0-9-]{1,32}\Z")
NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,79}\Z")
HASH = re.compile(r"[a-f0-9]{64}\Z")
TERMINAL = {"Succeeded", "Failed", "Stopped"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def json_digest(value):
    import hashlib
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()


class Arm:
    def __init__(self, token):
        self.token = token
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def call(self, method, path, body=None):
        require(path.startswith("/subscriptions/") and not any(c in path for c in ("?", "#", "%", "\\", "\r", "\n")), "Invalid ARM path")
        request = Request(ARM + path + "?api-version=" + API, method=method,
                          data=None if body is None else json.dumps(body).encode(),
                          headers={"Authorization": "Bearer " + self.token(), "Content-Type": "application/json"})
        with self.opener.open(request, timeout=8) as response:
            raw = response.read(1_000_001)
            require(len(raw) <= 1_000_000, "ARM response too large")
            return response.status, json.loads(raw) if raw else None


def exact_execution(job_id, value):
    require(isinstance(value, dict) and isinstance(value.get("name"), str) and NAME.fullmatch(value["name"]), "Execution identity missing")
    require(value.get("id", "").lower() == (job_id + "/executions/" + value["name"]).lower(), "Execution scope mismatch")
    return value["name"]


def approved_template(job, config, attempt):
    require(job.get("id", "").lower() == config["jobId"].lower(), "Job scope mismatch")
    props = job["properties"]
    require(props.get("environmentId", "").lower() == config["environmentId"].lower() and props.get("workloadProfileName") == config["workloadProfileName"], "Unexpected environment/profile")
    require(props.get("provisioningState") == "Succeeded", "Job not ready")
    # Hash the whole returned execution configuration and identity, not only image.
    require(json_digest({"configuration": props["configuration"], "template": props["template"], "identity": job.get("identity")}) == config["jobSpecSha256"], "Job specification changed")
    settings = props["configuration"]
    trigger = settings.get("manualTriggerConfig", {})
    require(settings.get("triggerType") == "Manual" and settings.get("replicaRetryLimit") == 0 and
            trigger.get("parallelism") == 1 and trigger.get("replicaCompletionCount") == 1 and
            type(settings.get("replicaTimeout")) is int and 1 <= settings["replicaTimeout"] <= config["maxAllocatedSeconds"], "Unsafe job execution configuration")
    template = copy.deepcopy(props["template"])
    require(len(template.get("containers", [])) == 1 and not template.get("initContainers"), "Unexpected containers")
    container = template["containers"][0]
    require(container["name"] == config["containerName"] and container["image"] == config["image"] and
            config["image"].endswith("@" + config["imageDigest"]), "Unapproved image")
    require(not container.get("command") and not container.get("args"), "Unexpected command override")
    env = container.get("env", [])
    require(not any(item.get("name") == "MKETY_LTX_ATTEMPT" or item.get("secretRef") for item in env), "Unsafe runner environment")
    container["env"] = env + [{"name": "MKETY_LTX_ATTEMPT", "value": attempt}]
    # Only the reviewed execution container template, with one server-generated
    # attempt selector. Never forward a caller-supplied image or command.
    return {"containers": [container]}


def inventory(arm, job_id):
    code, payload = arm.call("GET", job_id + "/executions")
    require(code == 200 and isinstance(payload, dict) and isinstance(payload.get("value"), list) and not payload.get("nextLink"), "Incomplete execution inventory")
    rows = payload["value"]
    names = [exact_execution(job_id, row) for row in rows]
    require(len(names) == len(set(names)), "Ambiguous execution inventory")
    return rows


def idle(arm, job_id):
    rows = inventory(arm, job_id)
    require(all(row.get("properties", {}).get("status") in TERMINAL for row in rows), "An existing execution may still allocate GPU")
    return {row["name"] for row in rows}


def match_attempt(row, config, attempt):
    template = row.get("properties", {}).get("template", {})
    containers = template.get("containers", [])
    if len(containers) != 1 or template.get("initContainers"):
        return False
    container = containers[0]
    env = [item for item in container.get("env", []) if item.get("name") == "MKETY_LTX_ATTEMPT"]
    return container.get("image") == config["image"] and container.get("name") == config["containerName"] and env == [{"name": "MKETY_LTX_ATTEMPT", "value": attempt}]


def discover(arm, job_id, config, attempt, prior, started, limit, sleep, clock):
    # The list/get API exposes the execution template. Only the exact newly
    # visible attempt selector and approved image can identify an async start.
    while clock() - started < limit:
        rows = inventory(arm, job_id)
        candidates = [row for row in rows if row["name"] not in prior and match_attempt(row, config, attempt)]
        require(len(candidates) <= 1, "Ambiguous asynchronous start")
        require(all(row in candidates or row.get("properties", {}).get("status") in TERMINAL for row in rows), "Unexpected concurrent execution")
        if candidates:
            return candidates[0]["name"]
        sleep(2)
    raise ValueError("Asynchronous start unresolved")


def assert_not_cancelled(control, attempt):
    marker = control / "cancel.json"
    if marker.exists():
        value = json_file(marker, 1000)
        require(value == {"attemptKey": attempt}, "Invalid cancellation identity")
        raise ValueError("Cancellation requested")


def run(work, control, config, arm, measured, sleep=time.sleep, clock=time.monotonic):
    work, control = Path(work).absolute(), Path(control).resolve()
    require(work.name == control.name and work.parent != control.parent and not control.is_relative_to(work.parent) and not work.is_relative_to(control.parent), "Separate trusted control directory required")
    request = json_file(control / "request.json", 24000)
    allocation = json_file(control / "allocation.json", 4000)
    attempt = request["attemptKey"]
    require(re.fullmatch(r"capability:[a-f0-9]{64}", attempt) and work.name == attempt.split(":")[1], "Attempt directory mismatch")
    require(all(allocation[k] == request[k] for k in ("attemptKey",)) and allocation["imageDigest"] == config["imageDigest"] and
            allocation["pipelineVersion"] == config["pipelineVersion"] and request["codeRevision"] == CODE_REVISION and
            request["weightsManifestSha256"] == config["weightsManifestSha256"], "Unapproved execution identity")
    limit = allocation["maxAllocatedSeconds"]
    require(type(limit) is int and 1 <= limit <= config["maxAllocatedSeconds"], "Invalid allocation bound")
    job_id = config["jobId"]
    require(JOB.fullmatch(job_id), "Invalid job ID")
    require(not (control / "dispatch.json").exists(), "Existing dispatch must be reconciled")
    assert_not_cancelled(control, attempt)
    code, job = arm.call("GET", job_id)
    require(code == 200, "Job unavailable")
    template = approved_template(job, config, attempt)
    # This check is additional to the authoritative PostgreSQL shared slot and
    # persistent launcher journal. RBAC must restrict all starts to this launcher.
    require(job["properties"]["configuration"]["replicaTimeout"] <= limit, "Provider replica timeout exceeds this agreement")
    prior = idle(arm, job_id)
    assert_not_cancelled(control, attempt)
    atomic_json(control / "dispatch.json", {"attemptKey": attempt, "jobId": job_id, "status": "dispatching"})
    started = clock()
    code, response = arm.call("POST", job_id + "/start", template)
    # For 202, use only the fixed execution inventory, not a response URL.
    # Lost responses or no exact visible attempt remain unknown.
    if code == 200:
        name = exact_execution(job_id, response)
        require(name not in prior, "Unexpected prior execution")
    elif code == 202:
        name = discover(arm, job_id, config, attempt, prior, started, limit, sleep, clock)
    else:
        raise ValueError("Uncertain start requires reconciliation")
    execution_path = job_id + "/executions/" + name
    atomic_json(control / "execution.json", {"attemptKey": attempt, "executionId": execution_path})
    try:
        while clock() - started < limit:
            assert_not_cancelled(control, attempt)
            code, execution = arm.call("GET", execution_path)
            require(code == 200 and exact_execution(job_id, execution) == name and match_attempt(execution, config, attempt), "Execution status unavailable")
            status = execution.get("properties", {}).get("status")
            if status == "Succeeded":
                break
            require(status not in TERMINAL, "Execution unsuccessful")
            sleep(2)
        else:
            raise ValueError("Allocation deadline exceeded")
    except Exception:
        # Best-effort stop of the exact known execution, never all jobs. Stop
        # acceptance is not proof of deallocation; launcher retains unknown.
        try:
            code, current = arm.call("GET", execution_path)
            if code == 200 and exact_execution(job_id, current) == name and match_attempt(current, config, attempt) and current.get("properties", {}).get("status") not in TERMINAL:
                arm.call("POST", execution_path + "/stop")
        except Exception:
            pass
        raise
    require(clock() - started <= limit, "Allocation deadline exceeded")
    # Separate approved evidence reader (not the GPU job or runner) verifies
    # actual allocated seconds including startup/cooldown and termination.
    result = json.loads(read_work_file(work, "result.json", 8000))
    require(result["attemptKey"] == attempt and
            result["outputSha256"] == sha(read_work_output(work)), "Output evidence unavailable")
    receipt = measured(execution_path, attempt, result["outputSha256"])
    expected = {"attemptKey", "imageDigest", "providerRequestId", "allocatedSeconds", "allocationTerminated", "provenanceRef", "outputSha256"}
    require(isinstance(receipt, dict) and set(receipt) == expected and receipt["attemptKey"] == attempt and
            receipt["imageDigest"] == config["imageDigest"] and receipt["providerRequestId"] == execution_path and
            receipt["outputSha256"] == result["outputSha256"] and receipt["allocationTerminated"] is True and
            type(receipt["allocatedSeconds"]) is int and 1 <= receipt["allocatedSeconds"] <= limit and
            isinstance(receipt["provenanceRef"], str) and 0 < len(receipt["provenanceRef"]) <= 200, "Actual allocation receipt unavailable")
    # No other active execution, including a replica stuck in transition.
    idle(arm, job_id)
    atomic_json(control / "controller-receipt.json", receipt)


def main():
    require(len(sys.argv) == 3, "Attempt and separate control directories required")
    config = json_file(Path("/config/aca-approved.json"), 12000)
    fields = {"jobId", "environmentId", "workloadProfileName", "jobSpecSha256", "containerName", "image", "imageDigest",
              "pipelineVersion", "weightsManifestSha256", "maxAllocatedSeconds", "identityClientId"}
    require(set(config) in (fields | {"meterReaderSha256"}, fields | {"allocationEvidenceKeySha256"}), "Incomplete controller approval")
    require(JOB.fullmatch(config["jobId"]) and re.fullmatch(r"sha256:[a-f0-9]{64}", config["imageDigest"]) and
            HASH.fullmatch(config["jobSpecSha256"]) and HASH.fullmatch(config["weightsManifestSha256"]) and
            type(config["maxAllocatedSeconds"]) is int and 1 <= config["maxAllocatedSeconds"] <= 480 and
            re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", config["identityClientId"], re.I), "Invalid controller approval")
    work = Path(sys.argv[1]).absolute()
    control = Path(sys.argv[2]).resolve()
    require(work.parent == Path("/attempts") and control.parent == Path("/control") and work.name == control.name and HASH.fullmatch(work.name), "Invalid attempt path")
    # Dedicated launcher managed identity only, no DefaultAzureCredential or
    # CLI fallback. The reviewed dependency image supplies azure-identity.
    from azure.identity import ManagedIdentityCredential
    credential = ManagedIdentityCredential(client_id=config["identityClientId"])
    arm = Arm(lambda: credential.get_token("https://management.azure.com/.default").token)
    if "allocationEvidenceKeySha256" in config:
        require(HASH.fullmatch(config["allocationEvidenceKeySha256"]), "Invalid allocation signer")
        run(work, control, config, arm, lambda execution, attempt, output_hash:
            allocation_receipt("/evidence/allocation", "/config/allocation-public.pem", config["allocationEvidenceKeySha256"],
                               execution, attempt, output_hash, config["imageDigest"]))
        return
    meter = Path("/config/approved-meter-reader")
    require(meter.is_file() and not meter.is_symlink() and digest(meter) == config["meterReaderSha256"], "Meter reader unavailable")
    def measured(execution_id, attempt, output_hash):
        require(digest(meter) == config["meterReaderSha256"], "Meter reader changed")
        result = subprocess.run([str(meter), execution_id, attempt, output_hash], check=True, timeout=8,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={"PATH": "/usr/bin:/bin", "HOME": "/tmp"})
        require(len(result.stdout) <= 8000, "Meter response too large")
        return json.loads(result.stdout)
    run(work, control, config, arm, measured)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("ACA execution requires reconciliation", file=sys.stderr)
        sys.exit(1)
