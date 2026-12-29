import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from runner import CODE_REVISION, WEIGHTS, command, frame_count, inference_dimensions, load_weights, output_dimensions, validate_request


def request(mode="text"):
    mime = {"image": "image/png", "audio": "audio/wav", "video": "video/mp4"}
    return {"model": "LTX-2.5", "codeRevision": CODE_REVISION, "weightsManifestSha256": "a" * 64,
            "attemptKey": "capability:" + "b" * 64, "mode": mode, "prompt": "--not-an-option",
            "durationMs": 5000, "aspectRatio": "16:9", "maxExecutionSeconds": 120,
            "source": None if mode == "text" else {"sha256": "c" * 64, "contentType": mime[mode]}}


class RunnerTests(unittest.TestCase):
    def test_modes_use_only_fixed_pipeline_and_local_paths(self):
        weights = {role: "/models/" + role + ".safetensors" for role in WEIGHTS}
        for mode, module in {"text": "distilled", "image": "distilled", "audio": "a2vid_two_stage", "video": "ic_lora"}.items():
            data = validate_request(request(mode))
            args = command(data, weights, Path("/work/source"), Path("/work/output.mp4"))
            self.assertEqual(args[2], "ltx_pipelines." + module)
            self.assertIn("--prompt=--not-an-option", args)
            self.assertNotIn("--not-an-option", args)
            self.assertIn("cpu", args)
            self.assertEqual(args[args.index("--transformer-path") + 1], weights["dev_transformer" if mode == "audio" else "distilled_transformer"])
            if mode != "text":
                self.assertIn("/work/source", args)
        self.assertEqual(frame_count(5000), 121)
        with self.assertRaises(ValueError):
            frame_count(5150)

    def test_paid_resolutions_use_native_grid_without_upscaling(self):
        weights = {role: "/models/" + role + ".safetensors" for role in WEIGHTS}
        for resolution, sizes in {"720p": {"16:9": (1280,720), "9:16": (720,1280), "1:1": (720,720)},
                                  "1080p": {"16:9": (1920,1080), "9:16": (1080,1920), "1:1": (1080,1080)}}.items():
            for ratio, exact in sizes.items():
                data = validate_request({**request(), "resolution": resolution, "aspectRatio": ratio})
                self.assertEqual(output_dimensions(data), exact)
                w, h = inference_dimensions(data)
                self.assertTrue(w >= exact[0] and h >= exact[1] and w % 64 == h % 64 == 0)
                args = command(data, weights, None, Path("/work/native.mp4"))
                self.assertEqual((int(args[args.index("--width")+1]), int(args[args.index("--height")+1])), (w,h))
        with self.assertRaises(ValueError):
            validate_request({**request(), "resolution": "4k"})

    def test_request_refuses_unreviewed_fields_or_modes(self):
        for changes in [{"extra": "no"}, {"codeRevision": "main"}, {"mode": "unknown"}, {"durationMs": True}, {"maxExecutionSeconds": 481}, {"source": {"sha256": "c" * 64, "contentType": "video/mp4"}}]:
            with self.assertRaises(ValueError):
                validate_request({**request(), **changes})

    def test_verified_manifest_rejects_tampering_and_path_escape(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            entries = {}
            for role in WEIGHTS:
                path = root / (role + ".safetensors")
                path.write_text(role)
                entries[role] = {"path": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
            manifest = {"model": "LTX-2.5", "codeRevision": CODE_REVISION, "weights": entries}
            target = root / "manifest.json"
            def write():
                target.write_text(json.dumps(manifest))
                return hashlib.sha256(target.read_bytes()).hexdigest()
            expected = write()
            self.assertEqual(set(load_weights(root, expected)), WEIGHTS)
            (root / entries["ic_lora"]["path"]).write_text("tampered")
            with self.assertRaises(ValueError):
                load_weights(root, expected)
            entries["ic_lora"]["path"] = "../outside.safetensors"
            with self.assertRaises(ValueError):
                load_weights(root, write())


if __name__ == "__main__":
    unittest.main()
