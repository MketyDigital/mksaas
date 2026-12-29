"""Independent deterministic media checks. These can veto review, never approve
semantic safety, provenance or factual fidelity. A separately authenticated
content verdict is still required by the review gateway.
"""
import subprocess

def sample(path, seconds):
    # Decode bounded frames at evenly spaced points in the private input.
    # Fixed raster and frame count bound the returned data.
    result = subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
        "-protocol_whitelist", "file,pipe", "-threads", "1", "-i", str(path),
        "-vf", "fps=" + str(4 / max(seconds, 0.25)) + ",scale=32:32,format=gray",
        "-frames:v", "4", "-threads", "1", "-f", "rawvideo", "pipe:1",
    ], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
       timeout=20, check=True)
    if not 1024 <= len(result.stdout) <= 4096 or len(result.stdout) % 1024:
        raise ValueError("Independent frame assessment unavailable")
    return [result.stdout[i:i+1024] for i in range(0, len(result.stdout), 1024)]

def assess_media(output, source, packet, probe, duration_ms):
    info = probe(output)
    streams = info.get("streams", [])
    if any(stream.get("codec_type") not in ("video", "audio") for stream in streams):
        raise ValueError("Unexpected output stream")
    frames = sample(output, duration_ms(info) / 1000)
    if all(max(frame) - min(frame) < 3 for frame in frames):
        raise ValueError("Unusable output frames")
    if packet["mode"] == "video":
        if source is None:
            raise ValueError("Source assessment unavailable")
        source_info = probe(source)
        if abs(duration_ms(source_info) - duration_ms(info)) > 100:
            raise ValueError("Source timing differs")
        # Decode the source independently so corrupted input cannot pass on
        # metadata alone. Motion and factual fidelity require signed review.
        sample(source, duration_ms(source_info) / 1000)
