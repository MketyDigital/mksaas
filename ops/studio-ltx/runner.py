"""One-shot, network-isolated LTX candidate. Never a billing or safety authority."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

CODE_REVISION = "c3a7efb18256cba2d76cc32f5b47811d7c9ad642"
MAX_BYTES = 24_000_000
RESOLUTIONS = {"16:9": (1024, 576), "9:16": (576, 1024), "1:1": (640, 640)}
OUTPUT_RESOLUTIONS = {
    "720p": {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (720, 720)},
    "1080p": {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080)},
}
SOURCE_TYPES = {"image": {"image/png": "png"}, "audio": {"audio/wav": "wav", "audio/mpeg": "mp3", "audio/flac": "flac"}, "video": {"video/mp4": "mp4"}}
COMMON_WEIGHTS = {"text_encoder", "video_vae", "audio_vae", "spatial_upsampler"}
WEIGHTS = COMMON_WEIGHTS | {"distilled_transformer", "dev_transformer", "distilled_lora", "ic_lora"}
DIGEST = re.compile(r"[a-f0-9]{64}\Z")
FIELDS = {"model", "codeRevision", "weightsManifestSha256", "attemptKey", "mode", "prompt", "durationMs", "aspectRatio", "maxExecutionSeconds", "source"}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def json_file(path, maximum):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= maximum, "Invalid JSON file")
    with path.open("rb") as data:
        return json.load(data)


def output_dimensions(request):
    return OUTPUT_RESOLUTIONS[request["resolution"]][request["aspectRatio"]] if "resolution" in request else RESOLUTIONS[request["aspectRatio"]]


def inference_dimensions(request):
    width, height = output_dimensions(request)
    # Two-stage LTX spatial grid. Generate at least the advertised size and
    # crop only excess border pixels; never upscale the legacy low-res output.
    if "resolution" in request:
        return ((width + 63) // 64 * 64, (height + 63) // 64 * 64)
    return width, height


def validate_request(request):
    require(isinstance(request, dict) and set(request) in (FIELDS, FIELDS | {"resolution"}), "Invalid request fields")
    if "resolution" in request:
        require(isinstance(request["resolution"], str) and request["resolution"] in OUTPUT_RESOLUTIONS, "Invalid resolution")
    require(request["model"] == "LTX-2.5" and request["codeRevision"] == CODE_REVISION, "Wrong model revision")
    require(isinstance(request["weightsManifestSha256"], str) and DIGEST.fullmatch(request["weightsManifestSha256"]), "Invalid manifest digest")
    require(isinstance(request["attemptKey"], str) and re.fullmatch(r"capability:[a-f0-9]{64}", request["attemptKey"]), "Invalid attempt")
    require(isinstance(request["mode"], str) and request["mode"] in {"text", "image", "audio", "video"}, "Invalid mode")
    prompt = request["prompt"]
    require(isinstance(prompt, str) and 1 <= len(prompt.strip()) <= 4000 and "\0" not in prompt, "Invalid prompt")
    require(isinstance(request["aspectRatio"], str) and request["aspectRatio"] in RESOLUTIONS, "Invalid ratio")
    require(type(request["durationMs"]) is int and 1000 <= request["durationMs"] <= 30000, "Invalid duration")
    require(type(request["maxExecutionSeconds"]) is int and 1 <= request["maxExecutionSeconds"] <= 480, "Invalid execution bound")
    source = request["source"]
    if request["mode"] == "text":
        require(source is None, "Unexpected source")
    else:
        require(isinstance(source, dict) and set(source) == {"sha256", "contentType"}, "Invalid source")
        require(isinstance(source["sha256"], str) and DIGEST.fullmatch(source["sha256"]), "Invalid source digest")
        require(isinstance(source["contentType"], str) and source["contentType"] in SOURCE_TYPES[request["mode"]], "Invalid source type")
    return request


def frame_count(duration_ms):
    # LTX uses its temporal grid. Never silently stretch an unsupported clip.
    frames = 8 * round((duration_ms * 24 / 1000 - 1) / 8) + 1
    require(abs(frames * 1000 / 24 - duration_ms) <= 50, "Duration not supported at 24 fps")
    return frames


def load_weights(root, expected):
    manifest = root / "manifest.json"
    value = json_file(manifest, 16000)
    require(digest(manifest) == expected, "Weight manifest mismatch")
    require(isinstance(value, dict) and value.get("model") == "LTX-2.5" and value.get("codeRevision") == CODE_REVISION and set(value) == {"model", "codeRevision", "weights"}, "Wrong weight manifest")
    entries = value["weights"]
    require(isinstance(entries, dict) and set(entries) == WEIGHTS, "Incomplete reviewed weights")
    result = {}
    seen = set()
    for role, entry in entries.items():
        require(isinstance(entry, dict) and set(entry) == {"path", "sha256"}, "Invalid weight entry")
        relative = entry["path"]
        require(isinstance(relative, str) and re.fullmatch(r"[A-Za-z0-9_./-]+\.safetensors", relative), "Invalid weight path")
        parts = relative.split("/")
        require(all(part and part not in {".", ".."} for part in parts), "Invalid weight path")
        path = root.joinpath(*parts)
        require(path.resolve().is_relative_to(root.resolve()) and not any(root.joinpath(*parts[:i]).is_symlink() for i in range(1, len(parts) + 1)), "Weight path escaped")
        require(path.is_file() and path.stat().st_size > 0 and path not in seen, "Invalid weight file")
        require(isinstance(entry["sha256"], str) and DIGEST.fullmatch(entry["sha256"]) and digest(path) == entry["sha256"], "Weight digest mismatch")
        result[role] = str(path)
        seen.add(path)
    return result


def command(request, weights, source, output):
    mode = request["mode"]
    module = {"text": "distilled", "image": "distilled", "audio": "a2vid_two_stage", "video": "ic_lora"}[mode]
    transformer = weights["dev_transformer" if mode == "audio" else "distilled_transformer"]
    width, height = inference_dimensions(request)
    args = [sys.executable, "-m", "ltx_pipelines." + module,
            "--transformer-path", transformer, "--text-encoder-path", weights["text_encoder"],
            "--video-vae-path", weights["video_vae"], "--audio-vae-path", weights["audio_vae"],
            "--spatial-upsampler-path", weights["spatial_upsampler"], "--offload", "cpu",
            "--width", str(width), "--height", str(height), "--num-frames", str(frame_count(request["durationMs"])),
            "--frame-rate", "24", "--seed", str(int(request["attemptKey"][-8:], 16)),
            "--prompt=" + request["prompt"], "--output-path", str(output)]
    if mode == "image":
        args += ["--image", str(source), "0", "1.0", "replace"]
    elif mode == "audio":
        args += ["--distilled-lora", weights["distilled_lora"], "--audio-path", str(source)]
    elif mode == "video":
        args += ["--lora", weights["ic_lora"], "1.0", "--video-conditioning", str(source), "1.0"]
    return args


def probe(path):
    result = subprocess.run(["ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
                             "-show_entries", "format=duration:stream=codec_type,width,height,duration",
                             "-of", "json", str(path)], capture_output=True, timeout=10, check=True)
    require(len(result.stdout) <= 64000, "Probe result too large")
    return json.loads(result.stdout)


def duration_ms(info):
    value = float(info["format"]["duration"])
    require(math.isfinite(value) and value > 0, "Invalid media duration")
    return round(value * 1000)


def checked_source(request, work):
    if request["mode"] == "text":
        return None
    source = request["source"]
    path = work / ("source." + SOURCE_TYPES[request["mode"]][source["contentType"]])
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= MAX_BYTES, "Invalid source file")
    require(digest(path) == source["sha256"], "Source checksum mismatch")
    with path.open("rb") as stream:
        signature = stream.read(16)
    kind = source["contentType"]
    signatures = {"image/png": signature.startswith(b"\x89PNG\r\n\x1a\n"),
                  "audio/wav": signature[:4] == b"RIFF" and signature[8:12] == b"WAVE",
                  "audio/mpeg": signature.startswith(b"ID3") or (len(signature) > 1 and signature[0] == 255 and signature[1] & 224 == 224),
                  "audio/flac": signature.startswith(b"fLaC"), "video/mp4": signature[4:8] == b"ftyp"}
    require(signatures[kind], "Source format mismatch")
    info = probe(path)
    streams = info.get("streams", [])
    require(0 < len(streams) <= 8, "Unexpected source streams")
    if request["mode"] in {"image", "video"}:
        video = [s for s in streams if s["codec_type"] == "video"]
        require(len(video) == 1 and 1 <= video[0]["width"] <= 4096 and 1 <= video[0]["height"] <= 4096, "Source dimensions unavailable")
    if request["mode"] == "video":
        require(abs(duration_ms(info) - request["durationMs"]) <= 50, "Source duration differs from reviewed request")
    if request["mode"] == "audio":
        require(any(s["codec_type"] == "audio" for s in streams) and frame_count(request["durationMs"]) * 1000 / 24 <= duration_ms(info) <= 30000, "Source audio duration unavailable")
    return path


def run_command(args, seconds):
    # No shell and no captured customer prompt/output logs. Kill the process
    # group on timeout or termination, then let the container exit.
    process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, start_new_session=True)
    def terminate(_signum, _frame):
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
        raise SystemExit(1)
    old = signal.signal(signal.SIGTERM, terminate)
    try:
        require(process.wait(timeout=seconds) == 0, "Inference failed")
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        raise ValueError("Inference timeout") from None
    finally:
        signal.signal(signal.SIGTERM, old)


def execute(work=Path("/work"), models=Path("/models")):
    started = time.monotonic()
    require(not (work / "result.json").exists() and not (work / "output.mp4").exists() and not (work / "pending.mp4").exists(), "Use a new attempt directory")
    request = validate_request(json_file(work / "request.json", 24000))
    frames = frame_count(request["durationMs"])
    weights = load_weights(models, request["weightsManifestSha256"])
    source = checked_source(request, work)
    # Never accept CPU or a second visible GPU as a silent fallback.
    import torch
    require(torch.cuda.is_available() and torch.cuda.device_count() == 1, "One GPU required")
    device = torch.cuda.get_device_properties(0)
    require("A100" in device.name and device.total_memory >= 75 * 1024**3, "Approved A100 80 GB profile required")
    remaining = request["maxExecutionSeconds"] - math.ceil(time.monotonic() - started)
    require(remaining > 0, "Execution bound exhausted")
    pending = work / "pending.mp4"
    native = work / "native.mp4" if inference_dimensions(request) != output_dimensions(request) else pending
    require(not native.exists(), "Use a new attempt directory")
    run_command(command(request, weights, source, native), remaining)
    require(native.is_file() and not native.is_symlink() and 12 <= native.stat().st_size <= MAX_BYTES, "Native output unavailable")
    native_info = probe(native)
    native_video = [s for s in native_info.get("streams", []) if s["codec_type"] == "video"]
    nw, nh = inference_dimensions(request)
    require(len(native_video) == 1 and native_video[0]["width"] == nw and native_video[0]["height"] == nh, "Native dimensions mismatch")
    if native != pending:
        width, height = output_dimensions(request)
        remaining = request["maxExecutionSeconds"] - math.ceil(time.monotonic() - started)
        require(remaining > 0, "Execution bound exhausted")
        run_command(["ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-n", "-protocol_whitelist", "file",
                     "-f", "mov", "-i", str(native), "-map", "0:v:0", "-map", "0:a:0?",
                     "-vf", f"crop={width}:{height}", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
                     "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "copy", "-map_metadata", "-1", "-map_chapters", "-1",
                     "-movflags", "+faststart", "-fs", str(MAX_BYTES), str(pending)], remaining)
        native.unlink()
    require(pending.is_file() and not pending.is_symlink() and 12 <= pending.stat().st_size <= MAX_BYTES, "Output unavailable")
    with pending.open("rb") as stream:
        require(stream.read(12)[4:8] == b"ftyp", "Output format unavailable")
    info = probe(pending)
    actual = duration_ms(info)
    video = [s for s in info.get("streams", []) if s["codec_type"] == "video"]
    width, height = output_dimensions(request)
    require(len(video) == 1 and video[0]["width"] == width and video[0]["height"] == height, "Output dimensions mismatch")
    require(abs(actual - request["durationMs"]) <= 50, "Output duration mismatch")
    elapsed = math.ceil((time.monotonic() - started) * 1000)
    require(elapsed <= request["maxExecutionSeconds"] * 1000, "Execution bound exceeded")
    result = {"attemptKey": request["attemptKey"], "codeRevision": CODE_REVISION,
              "weightsManifestSha256": request["weightsManifestSha256"], "outputSha256": digest(pending),
              "durationMs": actual, "elapsedMs": elapsed, "numFrames": frames, "frameRate": 24}
    pending.rename(work / "output.mp4")
    with (work / "result.json").open("x", encoding="utf-8") as destination:
        json.dump(result, destination, separators=(",", ":"))
    # This is execution evidence only. It is not an allocated-GPU meter,
    # independent safety/fidelity approval, provenance claim or settlement.


if __name__ == "__main__":
    try:
        execute()
    except Exception:
        print("LTX candidate execution unavailable", file=sys.stderr)
        sys.exit(1)
