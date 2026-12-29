"""Trusted one-shot GPU Job entrypoint, not an HTTP server."""
import os
from pathlib import Path
import re
from runner import execute, require

if __name__ == "__main__":
    attempt = os.environ.get("MKETY_LTX_ATTEMPT", "")
    require(re.fullmatch(r"capability:[a-f0-9]{64}", attempt), "Invalid attempt selector")
    root = Path("/attempts")
    work = root / attempt.split(":")[1]
    require(work.is_dir() and not work.is_symlink() and work.resolve().parent == root.resolve(), "Attempt directory unavailable")
    execute(work, Path("/models"))
