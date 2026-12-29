"""Durable first-party LTX launcher boundary; no default GPU backend.

The independently reviewed controller executable must launch the pinned runner,
measure actual allocation including startup/cooldown, and prove termination.
Never infer allocated GPU time from runner elapsed time.
"""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import threading
from contextlib import closing
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

from independent_evidence import allocation_receipt, terminal_receipt
from runner import CODE_REVISION, MAX_BYTES, SOURCE_TYPES, digest, frame_count, json_file, require, validate_request

ATTEMPT = re.compile(r"capability:[a-f0-9]{64}\Z")
HASH = re.compile(r"[a-f0-9]{64}\Z")
IMAGE = re.compile(r"sha256:[a-f0-9]{64}\Z")
REF = re.compile(r"[A-Za-z0-9._:-]{1,160}\Z")
MAX_BODY = MAX_BYTES + 65_536
FIELDS = {"model", "codeRevision", "weightsManifestSha256", "imageDigest", "pipelineVersion", "mode", "prompt", "durationMs",
          "aspectRatio", "maxAllocatedSeconds", "attemptKey", "source"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def decode_packet(payload, source, approved):
    require(0 < len(payload) <= 24_000, "Invalid request size")
    packet = json.loads(payload)
    require(isinstance(packet, dict) and set(packet) in (FIELDS, FIELDS | {"resolution"}), "Invalid packet")
    for key in ("imageDigest", "codeRevision", "weightsManifestSha256", "pipelineVersion"):
        require(packet[key] == approved[key], "Unapproved runtime identity")
    require(packet["mode"] in approved["modes"], "Unapproved mode")
    if "resolution" in packet:
        require(packet["resolution"] in approved.get("resolutions", []), "Unapproved resolution")
    require(type(packet["maxAllocatedSeconds"]) is int and 1 <= packet["maxAllocatedSeconds"] <= approved["maxAllocatedSeconds"], "Invalid allocation bound")
    runner = {key: value for key, value in packet.items() if key not in {"imageDigest", "pipelineVersion", "maxAllocatedSeconds"}}
    runner["maxExecutionSeconds"] = packet["maxAllocatedSeconds"]
    validate_request(runner)
    frame_count(packet["durationMs"])
    if packet["source"] is None:
        require(source is None, "Unexpected source")
    else:
        require(source is not None and 0 < len(source) <= MAX_BYTES and sha(source) == packet["source"]["sha256"], "Source digest mismatch")
    return packet, runner


def atomic_json(path, value):
    temporary = path.with_suffix(".new")
    with temporary.open("x", encoding="utf-8") as output:
        json.dump(value, output, separators=(",", ":"))
        output.flush()
        os.fsync(output.fileno())
    temporary.replace(path)


def read_work_file(work, name, maximum):
    """Read one bounded regular file without following GPU-writable symlinks.

    The configured work root is a dedicated mount. Open the attempt directory
    and file relative to pinned directory descriptors to avoid check/open races.
    Never use GPU files as trusted control evidence.
    """
    require(HASH.fullmatch(work.name) and name in {"result.json", "output.mp4"}, "Invalid work file")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root_fd = os.open(work.parent, flags)
    try:
        attempt_fd = os.open(work.name, flags, dir_fd=root_fd)
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=attempt_fd)
            with os.fdopen(fd, "rb") as stream:
                before = os.fstat(stream.fileno())
                require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= maximum, "Invalid work file")
                data = stream.read(maximum + 1)
                after = os.fstat(stream.fileno())
                require(len(data) == before.st_size == after.st_size and
                        before.st_mtime_ns == after.st_mtime_ns and before.st_ctime_ns == after.st_ctime_ns,
                        "Work file changed")
                return data
        finally:
            os.close(attempt_fd)
    finally:
        os.close(root_fd)


def read_work_output(work):
    content = read_work_file(work, "output.mp4", MAX_BYTES)
    require(len(content) >= 12 and content[4:8] == b"ftyp", "Invalid output")
    return content


class Journal:
    def __init__(self, directory, approved, controller, control_directory=None):
        self.root = Path(directory).resolve()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.control_root = Path(control_directory or (str(self.root) + "-control")).resolve()
        require(self.control_root != self.root and not self.control_root.is_relative_to(self.root) and not self.root.is_relative_to(self.control_root), "Control volume must be separate")
        require(not (self.root / "attempts.sqlite").exists(), "Legacy journal requires offline reviewed migration")
        self.control_root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.approved = approved
        self.controller = controller
        self.path = self.control_root / "attempts.sqlite"
        with closing(self.connect()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS attempts(
                  key TEXT PRIMARY KEY, digest TEXT NOT NULL, status TEXT NOT NULL,
                  evidence TEXT, CHECK(status IN ('accepted','running','completed','unknown'))
                );
                CREATE TABLE IF NOT EXISTS undispatched(
                  key TEXT PRIMARY KEY, digest TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS terminated(
                  key TEXT PRIMARY KEY, digest TEXT NOT NULL, evidence TEXT NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_active ON attempts((1))
                  WHERE status IN ('accepted','running','unknown');
            """)
            # Crash recovery is conservative. Do not infer remote termination or
            # replay a previous request from a process restart.
            db.execute("UPDATE attempts SET status='unknown' WHERE status IN ('accepted','running')")

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=FULL")
        return db

    def status(self, key):
        require(ATTEMPT.fullmatch(key), "Invalid attempt key")
        with closing(self.connect()) as db:
            row = db.execute("SELECT digest,status,evidence FROM attempts WHERE key=? UNION ALL "
                             "SELECT digest,'not-dispatched',NULL FROM undispatched WHERE key=? UNION ALL "
                             "SELECT digest,'terminated',evidence FROM terminated WHERE key=?", (key,key,key)).fetchone()
        if row is None:
            return None
        result = {"attemptKey": key, "requestSha256": row[0], "status": row[1]}
        if row[1] in ("completed","terminated"):
            result["evidence"] = json.loads(row[2])
        return result

    def submit(self, payload, source, expected):
        require(HASH.fullmatch(expected) and hmac.compare_digest(sha(payload), expected), "Request digest mismatch")
        packet, runner = decode_packet(payload, source, self.approved)
        key = packet["attemptKey"]
        work = self.root / key.split(":")[1]
        control = self.control_root / key.split(":")[1]
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            require(not db.execute("SELECT 1 FROM undispatched WHERE key=? UNION ALL SELECT 1 FROM terminated WHERE key=?", (key,key)).fetchone(), "Terminal attempt cannot be replayed")
            prior = db.execute("SELECT digest,status FROM attempts WHERE key=?", (key,)).fetchone()
            if prior:
                db.execute("COMMIT")
                require(prior[0] == expected and prior[1] != "unknown", "Attempt conflict or unknown")
                return {"attemptKey": key, "requestSha256": expected, "status": prior[1]}, False
            require(not db.execute("SELECT 1 FROM attempts WHERE status IN ('accepted','running','unknown') LIMIT 1").fetchone(), "Allocation slot unavailable")
            # Only exact new attempts receive a private work directory. An
            # orphan directory after a crash is never reused.
            work.mkdir(mode=0o700)
            control.mkdir(mode=0o700)
            atomic_json(work / "request.json", runner)
            atomic_json(control / "request.json", runner)
            atomic_json(control / "allocation.json", {field: packet[field] for field in ("imageDigest", "pipelineVersion", "maxAllocatedSeconds", "attemptKey")})
            if source is not None:
                extension = SOURCE_TYPES[packet["mode"]][packet["source"]["contentType"]]
                with (work / ("source." + extension)).open("xb") as file:
                    file.write(source)
                    file.flush()
                    os.fsync(file.fileno())
            db.execute("INSERT INTO attempts(key,digest,status) VALUES(?,?,'accepted')", (key, expected))
            db.execute("COMMIT")
        return {"attemptKey": key, "requestSha256": expected, "status": "accepted"}, True

    def verified_evidence(self, key):
        require(ATTEMPT.fullmatch(key), "Invalid attempt key")
        work = self.root / key.split(":")[1]
        control = self.control_root / key.split(":")[1]
        request = json_file(control / "request.json", 24_000)
        allocation = json_file(control / "allocation.json", 4000)
        require(request["attemptKey"] == key and allocation["attemptKey"] == key, "Control identity mismatch")
        # The controller writes actual allocation and termination evidence.
        # It is separately trusted and must not be the GPU runner itself.
        result = json.loads(read_work_file(work, "result.json", 8000))
        output_hash = sha(read_work_output(work))
        if (control / "controller-receipt.json").exists():
            measured = json_file(control / "controller-receipt.json", 8000)
        else:
            # Late provider evidence can arrive after the controller's bounded
            # polling window. Only a signed exact allocation receipt qualifies.
            require("allocationEvidenceKeySha256" in self.approved, "Allocation evidence missing")
            execution = json_file(control / "execution.json", 4000)
            require(execution["attemptKey"] == key, "Execution identity mismatch")
            measured = allocation_receipt("/evidence/allocation", "/config/allocation-public.pem",
                self.approved["allocationEvidenceKeySha256"], execution["executionId"], key,
                output_hash, allocation["imageDigest"])
        require(result["attemptKey"] == key and result["codeRevision"] == request["codeRevision"] and
                result["weightsManifestSha256"] == request["weightsManifestSha256"] and result["outputSha256"] == output_hash, "Runner identity mismatch")
        require(type(result["durationMs"]) is int and abs(result["durationMs"] - request["durationMs"]) <= 50, "Output duration mismatch")
        require(set(measured) == {"attemptKey", "imageDigest", "providerRequestId", "allocatedSeconds", "allocationTerminated", "provenanceRef", "outputSha256"}, "Incomplete allocation receipt")
        require(measured["attemptKey"] == key and measured["imageDigest"] == allocation["imageDigest"] and
                measured["allocationTerminated"] is True and measured["outputSha256"] == output_hash and
                type(measured["allocatedSeconds"]) is int and 1 <= measured["allocatedSeconds"] <= allocation["maxAllocatedSeconds"], "Allocation evidence unavailable")
        for field in ("providerRequestId", "provenanceRef"):
            require(isinstance(measured[field], str) and 0 < len(measured[field]) <= 200, "Invalid receipt evidence")
        evidence = {field: measured[field] for field in ("imageDigest", "providerRequestId", "allocatedSeconds", "provenanceRef", "outputSha256")}
        evidence.update(codeRevision=result["codeRevision"], weightsManifestSha256=result["weightsManifestSha256"],
                    pipelineVersion=allocation["pipelineVersion"], durationMs=result["durationMs"])
        return evidence

    def request_cancel(self, key, expected):
        require(ATTEMPT.fullmatch(key) and HASH.fullmatch(expected), "Invalid cancellation identity")
        control = self.control_root / key.split(":")[1]
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            terminal = db.execute("SELECT digest FROM undispatched WHERE key=?", (key,)).fetchone()
            if terminal:
                require(hmac.compare_digest(terminal[0], expected), "Cancellation identity mismatch")
                db.execute("COMMIT")
                return True
            row = db.execute("SELECT digest,status FROM attempts WHERE key=?", (key,)).fetchone()
            require(row is not None and hmac.compare_digest(row[0], expected), "Cancellation identity mismatch")
            if row[1] == "completed":
                db.execute("COMMIT")
                return False
            marker = control / "cancel.json"
            if not marker.exists():
                atomic_json(marker, {"attemptKey": key})
            # The accepted -> running transition and this transaction are
            # serialized by SQLite. Only the still-accepted row proves no
            # controller invocation. Retain a permanent replay tombstone.
            if row[1] == "accepted":
                require(not (control / "dispatch.json").exists(), "Unexpected dispatch marker")
                db.execute("INSERT INTO undispatched(key,digest) VALUES(?,?)", (key,expected))
                require(db.execute("DELETE FROM attempts WHERE key=? AND status='accepted'", (key,)).rowcount == 1,
                        "Cancellation fence changed")
            # Running and unknown attempts remain blocked pending real evidence.
            db.execute("COMMIT")
            return True

    def run(self, key):
        require(ATTEMPT.fullmatch(key), "Invalid attempt key")
        work = self.root / key.split(":")[1]
        control = self.control_root / key.split(":")[1]
        with closing(self.connect()) as db:
            if db.execute("UPDATE attempts SET status='running' WHERE key=? AND status='accepted'", (key,)).rowcount != 1:
                return
        try:
            allocation = json_file(control / "allocation.json", 4000)
            self.controller(work, control, allocation["maxAllocatedSeconds"])
            evidence = self.verified_evidence(key)
            with closing(self.connect()) as db:
                db.execute("UPDATE attempts SET status='completed',evidence=? WHERE key=? AND status='running'", (json.dumps(evidence), key))
        except Exception:
            with closing(self.connect()) as db:
                db.execute("UPDATE attempts SET status='unknown' WHERE key=? AND status='running'", (key,))

    def recover_completed(self, key):
        """Receipt-only local recovery. No controller call or new allocation.
        Unknown without exact independently recorded evidence remains held."""
        require(ATTEMPT.fullmatch(key), "Invalid attempt key")
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT status FROM attempts WHERE key=?", (key,)).fetchone()
            if row is None or row[0] != "unknown":
                return False
            evidence = self.verified_evidence(key)
            db.execute("UPDATE attempts SET status='completed',evidence=? WHERE key=? AND status='unknown'", (json.dumps(evidence), key))
            db.execute("COMMIT")
        return True

    def recover_overrun(self, key):
        """A late signed allocation can prove an overrun without delivering output.
        The unknown journal state has never exposed the output endpoint. Preserve
        the measured expense and a permanent tombstone; never start another job.
        """
        if "allocationEvidenceKeySha256" not in self.approved:
            return False
        require(ATTEMPT.fullmatch(key), "Invalid attempt")
        control = self.control_root / key.split(":")[1]
        work = self.root / key.split(":")[1]
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT digest,status FROM attempts WHERE key=?", (key,)).fetchone()
            if row is None or row[1] != "unknown":
                return False
            execution = json_file(control / "execution.json", 4000)
            allocation = json_file(control / "allocation.json", 4000)
            require(execution["attemptKey"] == key and allocation["attemptKey"] == key, "Execution identity mismatch")
            output_hash = sha(read_work_output(work))
            measured = allocation_receipt("/evidence/allocation", "/config/allocation-public.pem",
                self.approved["allocationEvidenceKeySha256"], execution["executionId"], key,
                output_hash, allocation["imageDigest"])
            require(measured["allocationTerminated"] is True and measured["attemptKey"] == key and
                    measured["imageDigest"] == allocation["imageDigest"] and
                    measured["providerRequestId"] == execution["executionId"] and
                    measured["outputSha256"] == output_hash and
                    type(measured["allocatedSeconds"]) is int and
                    allocation["maxAllocatedSeconds"] < measured["allocatedSeconds"] <= 86400 and
                    re.fullmatch(r"signed-allocation:[a-f0-9]{64}", measured["provenanceRef"]),
                    "Overrun evidence unavailable")
            proof = {field: measured[field] for field in ("providerRequestId", "imageDigest", "allocatedSeconds",
                     "allocationTerminated", "provenanceRef")}
            proof["outcome"] = "no-delivery"
            db.execute("INSERT INTO terminated(key,digest,evidence) VALUES(?,?,?)", (key,row[0],json.dumps(proof)))
            require(db.execute("DELETE FROM attempts WHERE key=? AND status='unknown'", (key,)).rowcount == 1,
                    "Overrun fence changed")
            db.execute("COMMIT")
        return True

    def recover_terminated(self, key):
        """No GPU call. Accept only independent signed allocation/stop evidence
        bound to the exact persisted execution and original request digest.
        A completed journal row is never replaced; an unknown without proof
        keeps the global launcher slot blocked."""
        if "terminalEvidenceKeySha256" not in self.approved:
            return False
        require(ATTEMPT.fullmatch(key), "Invalid attempt")
        control = self.control_root / key.split(":")[1]
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT digest,status FROM attempts WHERE key=?", (key,)).fetchone()
            if row is None or row[1] != "unknown":
                return False
            execution = json_file(control / "execution.json", 4000)
            allocation = json_file(control / "allocation.json", 4000)
            require(execution["attemptKey"] == key and allocation["attemptKey"] == key, "Execution identity mismatch")
            proof = terminal_receipt("/evidence/terminal", "/config/terminal-public.pem", self.approved["terminalEvidenceKeySha256"],
                                     key, row[0], execution["executionId"], allocation["imageDigest"])
            db.execute("INSERT INTO terminated(key,digest,evidence) VALUES(?,?,?)", (key,row[0],json.dumps(proof)))
            require(db.execute("DELETE FROM attempts WHERE key=? AND status='unknown'", (key,)).rowcount == 1, "Terminal fence changed")
            db.execute("COMMIT")
            return True

    def recover_recorded(self):
        with closing(self.connect()) as db:
            keys = [row[0] for row in db.execute("SELECT key FROM attempts WHERE status='unknown'")]
        for key in keys:
            try:
                self.recover_completed(key)
            except Exception:
                # No proof of terminal allocation: keep the hold.
                pass
            try:
                self.recover_overrun(key)
            except Exception:
                pass
            try:
                self.recover_terminated(key)
            except Exception:
                pass

    def output(self, key):
        state = self.status(key)
        require(state is not None and state["status"] == "completed", "Output unavailable")
        content = read_work_output(self.root / key.split(":")[1])
        require(sha(content) == state["evidence"]["outputSha256"], "Output changed")
        return content


def multipart(content_type, body):
    require(len(content_type) <= 200 and content_type.startswith("multipart/form-data;") and "\r" not in content_type and "\n" not in content_type, "Invalid multipart")
    message = BytesParser(policy=policy.default).parsebytes(("Content-Type: " + content_type + "\r\nMIME-Version: 1.0\r\n\r\n").encode() + body)
    require(message.is_multipart(), "Invalid multipart")
    parts = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        require(name in {"request", "source"} and name not in parts and not part.is_multipart() and not part.get("content-transfer-encoding"), "Invalid multipart part")
        parts[name] = part.get_payload(decode=True)
    require("request" in parts and isinstance(parts["request"], bytes), "Missing request")
    return parts["request"], parts.get("source")


def handler(journal, secret):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, _format, *_args):
            pass

        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def send(self, status, value, content_type="application/json"):
            data = value if isinstance(value, bytes) else json.dumps(value, separators=(",", ":")).encode()
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)

        def authorized(self):
            return hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer " + secret).encode())

        def do_POST(self):
            if self.authorized():
                cancel = re.fullmatch(r"/v1/attempts/(capability:[a-f0-9]{64})/cancel", unquote(self.path))
                if cancel:
                    try:
                        require(not self.headers.get("Transfer-Encoding") and self.headers.get("Content-Length", "0") == "0", "Invalid cancellation body")
                        pending = journal.request_cancel(cancel.group(1), self.headers.get("x-mkety-request-sha256", ""))
                        self.send(202, {"status": "cancellation-requested" if pending else "completed"})
                    except Exception:
                        self.send(422, {"error": "Attempt unavailable"})
                    return
            if not self.authorized() or self.path != "/v1/attempts":
                self.send(404, {"error": "Unavailable"})
                return
            try:
                require(not self.headers.get("Transfer-Encoding"), "Chunked input unavailable")
                size = int(self.headers.get("Content-Length", "0"))
                require(0 < size <= MAX_BODY, "Invalid body size")
                body = self.rfile.read(size)
                require(len(body) == size, "Incomplete body")
                payload, source = multipart(self.headers.get("Content-Type", ""), body)
                response, created = journal.submit(payload, source, self.headers.get("x-mkety-request-sha256", ""))
                if created:
                    threading.Thread(target=journal.run, args=(response["attemptKey"],), daemon=True).start()
                self.send(202, response)
            except Exception:
                self.send(422, {"error": "Attempt unavailable"})

        def do_GET(self):
            if not self.authorized():
                self.send(404, {"error": "Unavailable"})
                return
            try:
                path = unquote(self.path)
                match = re.fullmatch(r"/v1/attempts/(capability:[a-f0-9]{64})(/output)?", path)
                require(match is not None, "Invalid path")
                key = match.group(1)
                if match.group(2):
                    self.send(200, journal.output(key), "video/mp4")
                else:
                    # Late independent proof can resolve an unknown without
                    # restarting the service or dispatching another GPU.
                    try:
                        journal.recover_completed(key)
                    except Exception:
                        pass
                    try:
                        journal.recover_overrun(key)
                    except Exception:
                        pass
                    try:
                        journal.recover_terminated(key)
                    except Exception:
                        pass
                    result = journal.status(key)
                    require(result is not None, "Missing attempt")
                    self.send(200, result)
            except Exception:
                self.send(404, {"error": "Unavailable"})

    return Handler


def main():
    require(os.environ.get("MKETY_LTX_LAUNCHER_ENABLED") == "true", "Launcher disabled")
    secret = os.environ["MKETY_LTX_LAUNCHER_SECRET"]
    require(re.fullmatch(r"[A-Za-z0-9_-]{32,256}", secret), "Invalid secret")
    approved = json_file(Path("/config/approved.json"), 8000)
    fields = {"imageDigest", "weightsManifestSha256", "codeRevision", "pipelineVersion", "modes", "maxAllocatedSeconds", "controllerSha256"}
    require(fields.issubset(approved) and set(approved).issubset(fields | {"resolutions","terminalEvidenceKeySha256","allocationEvidenceKeySha256"}), "Invalid approval")
    for key in ("terminalEvidenceKeySha256","allocationEvidenceKeySha256"):
        if key in approved:
            require(HASH.fullmatch(approved[key]), "Invalid evidence signer")
    if "resolutions" in approved:
        require(isinstance(approved["resolutions"], list) and 1 <= len(approved["resolutions"]) <= 2 and
                all(r in {"720p", "1080p"} for r in approved["resolutions"]), "Invalid resolution approval")
    require(IMAGE.fullmatch(approved["imageDigest"]) and HASH.fullmatch(approved["weightsManifestSha256"]) and
            approved["codeRevision"] == CODE_REVISION and REF.fullmatch(approved["pipelineVersion"]) and
            type(approved["maxAllocatedSeconds"]) is int and 1 <= approved["maxAllocatedSeconds"] <= 480 and
            isinstance(approved["modes"], list) and 0 < len(approved["modes"]) <= 4 and all(m in {"text","image","audio","video"} for m in approved["modes"]), "Invalid approval")
    controller = Path("/config/approved-controller")
    require(controller.is_file() and not controller.is_symlink() and digest(controller) == approved["controllerSha256"], "Controller not approved")

    def execute(work, control, seconds):
        require(digest(controller) == approved["controllerSha256"], "Controller changed")
        # No shell, no inherited bearer secret, no controller installed by this package.
        subprocess.run([str(controller), str(work), str(control)], check=True, timeout=seconds + 20, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "HOME": "/tmp", **{key: os.environ[key] for key in ("IDENTITY_ENDPOINT", "IDENTITY_HEADER") if key in os.environ}})

    # Single instance on persistent storage. Never run overlapping revisions;
    # an unknown record blocks every new allocation until external reconciliation.
    journal = Journal("/attempts", approved, execute, "/control")
    journal.recover_recorded()
    ThreadingHTTPServer(("0.0.0.0", 8080), handler(journal, secret)).serve_forever()


if __name__ == "__main__":
    main()
