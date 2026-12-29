"""Verify independently signed exact evidence, never infer usage or a verdict.

The signer is an authorized operator outside the generation/launcher/reviewer
runtime. Evidence must originate from an accepted provider allocation record
or actual independent content review. This module does not make it true by
signing it, or collect supplier telemetry.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

HASH = re.compile(r"[a-f0-9]{64}\Z")
ATTEMPT = re.compile(r"capability:[a-f0-9]{64}\Z")
EXECUTION = re.compile(r"/subscriptions/[a-fA-F0-9-]{36}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft.App/jobs/[a-z0-9-]{1,32}/executions/[a-z0-9-]{1,80}\Z")

def require(value, message="Independent evidence unavailable"):
    if not value:
        raise ValueError(message)

def read_file(path, cap):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        before = os.fstat(file.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= cap)
        data = file.read(cap + 1)
        after = os.fstat(file.fileno())
        require(len(data) == before.st_size and after.st_size == before.st_size and after.st_mtime_ns == before.st_mtime_ns)
        return data

def sha(data):
    return hashlib.sha256(data).hexdigest()

def signed_json(root, name, public_key, key_sha256):
    require(HASH.fullmatch(name) and HASH.fullmatch(key_sha256))
    key = read_file(public_key, 4096)
    require(sha(key) == key_sha256, "Evidence signer changed")
    data = read_file(Path(root) / (name + ".json"), 16000)
    signature = read_file(Path(root) / (name + ".sig"), 64)
    require(len(signature) == 64)
    with tempfile.TemporaryDirectory(prefix="mkety-evidence-") as tmp:
        folder = Path(tmp)
        for filename, value in (("key.pem", key), ("payload", data), ("signature", signature)):
            (folder / filename).write_bytes(value)
        subprocess.run(["/usr/bin/openssl","pkeyutl","-verify","-pubin","-inkey",str(folder/"key.pem"),
                        "-rawin","-in",str(folder/"payload"),"-sigfile",str(folder/"signature")],
                       check=True,timeout=3,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, "Duplicate signed evidence field")
            result[key] = value
        return result
    def invalid_constant(_):
        raise ValueError("Invalid signed evidence number")
    value = json.loads(data, object_pairs_hook=unique_pairs, parse_constant=invalid_constant)
    require(isinstance(value,dict))
    return value, sha(data)

def allocation_receipt(root, public_key, key_sha256, execution, attempt, output_hash, image_digest):
    require(ATTEMPT.fullmatch(attempt) and EXECUTION.fullmatch(execution) and HASH.fullmatch(output_hash))
    value, evidence_hash = signed_json(root, attempt.split(":")[1], public_key, key_sha256)
    fields = {"kind","attemptKey","imageDigest","providerRequestId","allocatedSeconds","allocationTerminated","outputSha256","sourceEvidenceRef"}
    require(set(value)==fields and value["kind"]=="provider-allocation-v1" and value["attemptKey"]==attempt and
            value["imageDigest"]==image_digest and value["providerRequestId"]==execution and value["outputSha256"]==output_hash and
            value["allocationTerminated"] is True and type(value["allocatedSeconds"]) is int and 1<=value["allocatedSeconds"]<=86400 and
            isinstance(value["sourceEvidenceRef"],str) and 1<=len(value["sourceEvidenceRef"])<=200)
    return {k:value[k] for k in fields-{"kind","sourceEvidenceRef"}} | {"provenanceRef":"signed-allocation:"+evidence_hash}

def terminal_receipt(root, public_key, key_sha256, attempt, request_hash, execution, image_digest):
    require(ATTEMPT.fullmatch(attempt) and HASH.fullmatch(request_hash) and EXECUTION.fullmatch(execution))
    value, evidence_hash = signed_json(root, attempt.split(":")[1], public_key, key_sha256)
    fields={"kind","attemptKey","requestSha256","providerRequestId","imageDigest","allocatedSeconds","allocationTerminated","outcome","sourceEvidenceRef"}
    require(set(value)==fields and value["kind"]=="provider-terminal-v1" and value["attemptKey"]==attempt and
            value["requestSha256"]==request_hash and value["providerRequestId"]==execution and value["imageDigest"]==image_digest and
            value["allocationTerminated"] is True and value["outcome"]=="no-delivery" and type(value["allocatedSeconds"]) is int and
            1<=value["allocatedSeconds"]<=86400 and isinstance(value["sourceEvidenceRef"],str) and 1<=len(value["sourceEvidenceRef"])<=200)
    return {k:value[k] for k in ("providerRequestId","imageDigest","allocatedSeconds","allocationTerminated","outcome")} | {"provenanceRef":"signed-terminal:"+evidence_hash}

def review_verdict(work, root, public_key, key_sha256):
    work=Path(work)
    payload=read_file(work/"review.json",24000)
    packet=json.loads(payload)
    request_hash=sha(payload)
    output_hash=sha(read_file(work/"output.mp4",24000000))
    value, _ = signed_json(root, request_hash, public_key, key_sha256)
    fields={"kind","sourceEvidenceRef","requestSha256","outputSha256","reviewId","safety","provenance"}
    if packet["mode"]=="video":
        fields.add("fidelity")
    require(set(value)==fields and value["kind"]=="independent-content-review-v1" and
            isinstance(value["sourceEvidenceRef"],str) and 1<=len(value["sourceEvidenceRef"])<=200 and
            value["requestSha256"]==request_hash and value["outputSha256"]==output_hash and
            value["safety"]=="passed" and value["provenance"]=="passed")
    # The existing independent gateway checks source bytes, duration, raster,
    # review identity, and full fidelity fields again before releasing output.
    return {k:value[k] for k in fields-{"kind","sourceEvidenceRef"}}
