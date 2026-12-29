import unittest
from unittest.mock import patch
from content_preflight import assess_media

class PreflightTests(unittest.TestCase):
    def test_requires_source_decode_for_video(self):
        info = {"streams":[{"codec_type":"video"}]}
        with patch("content_preflight.sample", return_value=[bytes(range(256))*4]) as sample:
            assess_media("out", "src", {"mode":"video"}, lambda _:info, lambda _:1000)
            self.assertEqual(sample.call_count, 2)

    def test_rejects_unexpected_stream(self):
        with self.assertRaises(ValueError):
            assess_media("out", None, {"mode":"text"}, lambda _:{"streams":[{"codec_type":"data"}]}, lambda _:1000)

    def test_rejects_timing_drift(self):
        with patch("content_preflight.sample", return_value=[bytes(range(256))*4]):
            with self.assertRaises(ValueError):
                assess_media("out","src",{"mode":"video"},lambda p: {"duration":1000 if p=="out" else 1500},
                             lambda info:info["duration"])

if __name__ == "__main__":
    unittest.main()
