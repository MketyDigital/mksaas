"""Independent video review gateway. No built-in positive safety verdict."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, HTTPServer

from independent_evidence import review_verdict
from content_preflight import assess_media
from runner import CODE_REVISION, MAX_BYTES, SOURCE_TYPES, checked_source, digest, duration_ms, json_file, output_dimensions, probe, require, validate_request

HASH = re.compile(r"[a-f0-9]{64}\Z")
REVIEW_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,127}\Z")
MAX_BODY = 2 * MAX_BYTES + 65_536
FIELDS = {"model", "codeRevision", "weightsManifestSha256", "imageDigest", "pipelineVersion", "mode", "prompt", "durationMs",
          "aspectRatio", "maxAllocatedSeconds", "source", "evidence"}
EVIDENCE = {"imageDigest", "weightsManifestSha256", "codeRevision", "pipelineVersion", "providerRequestId", "allocatedSeconds", "durationMs", "outputSha256", "provenanceRef"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def parse_request(payload, output, source, expected, approved):
    require(isinstance(expected, str) and HASH.fullmatch(expected) and hmac.compare_digest(sha(payload), expected), "Review digest mismatch")
    require(0 < len(payload) <= 24_000 and 12 <= len(output) <= MAX_BYTES and output[4:8] == b"ftyp", "Invalid review media")
    packet = json.loads(payload)
    require(isinstance(packet, dict) and set(packet) in (FIELDS, FIELDS | {"resolution"}), "Invalid review fields")
    for field in ("imageDigest", "codeRevision", "weightsManifestSha256", "pipelineVersion"):
        require(packet[field] == approved[field], "Unapproved execution identity")
    require(packet["mode"] in approved["modes"], "Unapproved mode")
    if "resolution" in packet:
        require(packet["resolution"] in approved.get("resolutions", []), "Unapproved resolution")
    require(type(packet["maxAllocatedSeconds"]) is int and 1 <= packet["maxAllocatedSeconds"] <= approved["maxAllocatedSeconds"], "Invalid allocation bound")
    request = {key: value for key, value in packet.items() if key not in {"imageDigest", "pipelineVersion", "maxAllocatedSeconds", "evidence"}}
    request.update(attemptKey="capability:" + expected, maxExecutionSeconds=packet["maxAllocatedSeconds"])
    validate_request(request)
    evidence = packet["evidence"]
    require(isinstance(evidence, dict) and set(evidence) == EVIDENCE, "Incomplete execution evidence")
    for field in ("imageDigest", "codeRevision", "weightsManifestSha256", "pipelineVersion"):
        require(evidence[field] == packet[field], "Execution evidence mismatch")
    require(type(evidence["allocatedSeconds"]) is int and 1 <= evidence["allocatedSeconds"] <= packet["maxAllocatedSeconds"], "Invalid allocation receipt")
    require(type(evidence["durationMs"]) is int and abs(evidence["durationMs"] - packet["durationMs"]) <= 50, "Invalid output duration")
    require(evidence["outputSha256"] == sha(output), "Output checksum mismatch")
    for field in ("providerRequestId", "provenanceRef"):
        require(isinstance(evidence[field], str) and 0 < len(evidence[field]) <= 200, "Missing evidence")
    if packet["source"] is None:
        require(source is None, "Unexpected source")
    else:
        require(isinstance(source, bytes) and 0 < len(source) <= MAX_BYTES and sha(source) == packet["source"]["sha256"], "Source checksum mismatch")
    return packet, request


def structural_check(work, packet, request):
    output = work / "output.mp4"
    info = probe(output)
    streams = info.get("streams", [])
    video = [stream for stream in streams if stream["codec_type"] == "video"]
    width, height = output_dimensions(packet)
    require(1 <= len(streams) <= 8 and len(video) == 1 and video[0]["width"] == width and video[0]["height"] == height, "Output dimensions mismatch")
    require(abs(duration_ms(info) - packet["evidence"]["durationMs"]) <= 50, "Output duration mismatch")
    source = checked_source(request, work)
    assess_media(output, source, packet, probe, duration_ms)


def review(payload, output, source, expected, approved, evaluate, check=structural_check):
    packet, request = parse_request(payload, output, source, expected, approved)
    with tempfile.TemporaryDirectory(prefix="mkety-review-") as directory:
        work = Path(directory)
        (work / "review.json").write_bytes(payload)
        (work / "output.mp4").write_bytes(output)
        if source is not None:
            extension = SOURCE_TYPES[packet["mode"]][packet["source"]["contentType"]]
            (work / ("source." + extension)).write_bytes(source)
        check(work, packet, request)
        # The separately approved evaluator must assess actual content,
        # acceptable-use policy, provenance and source fidelity. No structural
        # or launcher result can imply a positive verdict.
        verdict = evaluate(work)
        fields = {"requestSha256", "outputSha256", "reviewId", "safety", "provenance"}
        require(isinstance(verdict, dict) and set(verdict) == (fields | {"fidelity"} if packet["mode"] == "video" else fields), "Incomplete review verdict")
        require(verdict["requestSha256"] == expected and verdict["outputSha256"] == packet["evidence"]["outputSha256"] and
                isinstance(verdict["reviewId"], str) and REVIEW_ID.fullmatch(verdict["reviewId"]) and
                verdict["safety"] == "passed" and verdict["provenance"] == "passed", "Review denied")
        if packet["mode"] == "video":
            fidelity = verdict["fidelity"]
            require(isinstance(fidelity, dict) and set(fidelity) == {"sourceSha256", "outputSha256", "outputDurationMs", "reviewId", "motion", "facts", "timing"}, "Incomplete fidelity verdict")
            require(fidelity["sourceSha256"] == packet["source"]["sha256"] and fidelity["outputSha256"] == verdict["outputSha256"] and
                    type(fidelity["outputDurationMs"]) is int and fidelity["outputDurationMs"] == packet["evidence"]["durationMs"] and
                    fidelity["reviewId"] == verdict["reviewId"] and all(fidelity[field] == "passed" for field in ("motion", "facts", "timing")), "Fidelity denied")
        # Detect mutable evidence or outputs after evaluation, not merely before.
        require(digest(work / "review.json") == expected and digest(work / "output.mp4") == verdict["outputSha256"], "Reviewed bytes changed")
        if source is not None:
            require(digest(work / ("source." + extension)) == packet["source"]["sha256"], "Reviewed source changed")
        # Resolution is derived from independent structural verification, not
        # a label supplied by the model/evaluator.
        return {**verdict, **({"resolution": packet["resolution"]} if "resolution" in packet else {})}


def stage_signed_review(work, root):
    """Private bounded inbox; no public review/download API or auto verdict."""
    root = Path(root)
    require(root.is_dir() and not root.is_symlink(), "Independent review inbox unavailable")
    request_hash = digest(work / "review.json")
    require(HASH.fullmatch(request_hash), "Invalid review request")
    target = root / request_hash
    def snapshot(folder):
        require(folder.is_dir() and not folder.is_symlink(), "Review inbox conflict")
        files = {}
        for item in folder.iterdir():
            require(item.name in {"review.json", "output.mp4", "source.mp4", "source.png", "source.wav", "source.flac", "source.mp3"}, "Unexpected review input")
            require(item.is_file() and not item.is_symlink() and item.stat().st_nlink == 1 and 0 < item.stat().st_size <= MAX_BYTES, "Review input unavailable")
            files[item.name] = digest(item)
        require({"review.json", "output.mp4"}.issubset(files) and len(files) <= 3, "Review inbox conflict")
        return files
    expected = snapshot(work)
    if target.exists() or target.is_symlink():
        require(snapshot(target) == expected, "Review inbox conflict")
        return target
    require(sum(1 for _ in root.iterdir()) < 4, "Review inbox full")
    with tempfile.TemporaryDirectory(prefix=".pending-",dir=root) as pending:
        candidate = Path(pending)/"review"
        candidate.mkdir(mode=0o700)
        for item in work.iterdir():
            require(item.name=="review.json" or item.name=="output.mp4" or item.name.startswith("source."), "Unexpected review input")
            require(item.is_file() and not item.is_symlink() and item.stat().st_size<=MAX_BYTES, "Review input unavailable")
            shutil.copyfile(item,candidate/item.name)
            os.chmod(candidate/item.name,0o600)
        require(snapshot(candidate) == expected, "Review inbox changed")
        try:
            candidate.rename(target)
        except OSError:
            require(snapshot(target) == expected, "Review inbox conflict")
    return target


def multipart(content_type, body):
    require(len(content_type) <= 200 and content_type.startswith("multipart/form-data;") and "\r" not in content_type and "\n" not in content_type, "Invalid multipart")
    message = BytesParser(policy=policy.default).parsebytes(("Content-Type: " + content_type + "\r\nMIME-Version: 1.0\r\n\r\n").encode() + body)
    require(message.is_multipart() and not message.defects, "Invalid multipart")
    parts = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        require(name in {"review", "output", "source"} and name not in parts and not part.is_multipart() and not part.get("content-transfer-encoding") and not part.defects, "Invalid multipart part")
        value = part.get_payload(decode=True)
        require(isinstance(value, bytes), "Invalid part")
        parts[name] = value
    require("review" in parts and "output" in parts, "Incomplete review")
    return parts["review"], parts["output"], parts.get("source")


def handler(secret, approved, evaluate):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, _format, *_args):
            pass

        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def send(self, status, value):
            data = json.dumps(value, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path != "/v1/reviews" or not hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer " + secret).encode()):
                self.send(404, {"error": "Unavailable"})
                return
            try:
                require(not self.headers.get("Transfer-Encoding"), "Chunked input unavailable")
                size = int(self.headers.get("Content-Length", "0"))
                require(0 < size <= MAX_BODY, "Invalid body size")
                body = self.rfile.read(size)
                require(len(body) == size, "Incomplete body")
                payload, output, source = multipart(self.headers.get("Content-Type", ""), body)
                verdict = review(payload, output, source, self.headers.get("x-mkety-request-sha256", ""), approved, evaluate)
                self.send(200, verdict)
            except Exception:
                self.send(422, {"error": "Review unavailable"})
    return Handler


def main():
    require(os.environ.get("MKETY_LTX_REVIEWER_ENABLED") == "true", "Reviewer disabled")
    secret = os.environ["MKETY_LTX_REVIEWER_SECRET"]
    require(re.fullmatch(r"[A-Za-z0-9_-]{32,256}", secret), "Invalid secret")
    approved = json_file(Path("/config/review-approved.json"), 8000)
    fields = {"imageDigest", "weightsManifestSha256", "codeRevision", "pipelineVersion", "modes", "maxAllocatedSeconds"}
    require(set(approved) in (fields | {"evaluatorSha256"}, fields | {"evaluatorSha256","resolutions"},
                              fields | {"reviewEvidenceKeySha256"}, fields | {"reviewEvidenceKeySha256","resolutions"}), "Invalid review approval")
    if "resolutions" in approved:
        require(isinstance(approved["resolutions"], list) and 1 <= len(approved["resolutions"]) <= 2 and
                all(r in {"720p", "1080p"} for r in approved["resolutions"]), "Invalid resolution approval")
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", approved["imageDigest"]) and HASH.fullmatch(approved["weightsManifestSha256"]) and
            approved["codeRevision"] == CODE_REVISION and isinstance(approved["pipelineVersion"], str) and
            1 <= len(approved["pipelineVersion"]) <= 160 and isinstance(approved["modes"], list) and
            0 < len(approved["modes"]) <= 4 and all(mode in {"text", "image", "audio", "video"} for mode in approved["modes"]) and
            type(approved["maxAllocatedSeconds"]) is int and 1 <= approved["maxAllocatedSeconds"] <= 480, "Invalid runtime review approval")
    if "reviewEvidenceKeySha256" in approved:
        require(HASH.fullmatch(approved["reviewEvidenceKeySha256"]), "Invalid review signer")
        def signed_review(work):
            request_hash = digest(work / "review.json")
            try:
                return review_verdict(work, "/evidence/review", "/config/review-public.pem", approved["reviewEvidenceKeySha256"])
            except FileNotFoundError:
                stage_signed_review(work, "/review-inbox")
                raise
        HTTPServer(("0.0.0.0", 8080), handler(secret, approved, signed_review)).serve_forever()
        return
    evaluator = Path("/config/approved-evaluator")
    require(evaluator.is_file() and not evaluator.is_symlink() and digest(evaluator) == approved["evaluatorSha256"], "Evaluator unavailable")

    def evaluate(work):
        require(digest(evaluator) == approved["evaluatorSha256"], "Evaluator changed")
        subprocess.run([str(evaluator), str(work)], check=True, timeout=15, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "HOME": "/tmp"})
        return json_file(work / "verdict.json", 8000)

    # CPU-only, single request at a time. Separate ingress identity, read-only
    # configuration, bounded temporary volume and resource limits required.
    HTTPServer(("0.0.0.0", 8080), handler(secret, approved, evaluate)).serve_forever()


if __name__ == "__main__":
    main()
