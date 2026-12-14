"""Tests for the CHAD CLI entry point."""

from __future__ import annotations

import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from chad import __version__
from chad.cli import _build_provider, main
from chad.config import Config
from chad.gateway import NvidiaNIMProvider


class CliTests(unittest.TestCase):
    def run_main(self, args):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch("sys.stdout", stdout), patch("sys.stderr", stderr):
            code = main(args)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_version_flag(self):
        code, out, err = self.run_main(["--version"])
        self.assertEqual(code, 0)
        self.assertIn(f"chad {__version__}", out)
        self.assertEqual(err, "")

    def test_help_flag(self):
        code, out, _err = self.run_main(["--help"])
        self.assertEqual(code, 0)
        self.assertIn("chad", out)
        self.assertIn("--version", out)

    def test_unknown_argument(self):
        code, _, _ = self.run_main(["--bogus"])
        self.assertEqual(code, 2)

    def test_no_command_prints_help(self):
        code, out, _ = self.run_main([])
        self.assertEqual(code, 0)
        self.assertIn("run", out)

    def test_invalid_config_exits_2_without_traceback_or_value(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "chad.toml").write_text(
                "[chad]\nprovider = 12345\n", encoding="utf-8"
            )
            code, _out, err = self.run_main(["--workspace", tmp])
        self.assertEqual(code, 2)
        self.assertIn("provider", err)
        self.assertNotIn("12345", err)
        self.assertNotIn("Traceback", err)

    def test_missing_explicit_config_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, _out, err = self.run_main(
                ["--workspace", tmp, "--config", str(Path(tmp) / "missing.toml")]
            )
        self.assertEqual(code, 2)
        self.assertIn("invalid config", err)
        self.assertNotIn("Traceback", err)

    def test_nvidia_provider_uses_nvidia_api_key_from_environment(self):
        config = Config(workspace_root=Path.cwd(), provider="nvidia")
        with patch.dict("os.environ", {"NVIDIA_API_KEY": "nvapi-test"}):
            provider = _build_provider(config)
        self.assertIsInstance(provider, NvidiaNIMProvider)
        self.assertEqual(provider.api_key, "nvapi-test")
        self.assertEqual(
            provider.base_url,
            "https://integrate.api.nvidia.com/v1",
        )

    def test_run_executes_task_with_fake_provider(self):
        # The task runs in an empty workspace: the configuration of the
        # repository (or of the developer) must not change the outcome. An
        # empty file stops the discovery at the workspace, so an ancestor
        # configuration cannot be picked up either.
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "chad.toml").write_text("", encoding="utf-8")
            code, out, _err = self.run_main(
                ["--workspace", tmp, "run", "list the workspace files"]
            )
        self.assertEqual(code, 0)
        self.assertIn("CHAD task", out)
        self.assertIn("outcome:", out)
        self.assertIn("completed", out)


if __name__ == "__main__":
    unittest.main()
