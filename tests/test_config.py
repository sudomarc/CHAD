"""Tests for application configuration loading."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from chad.config import (
    DEFAULT_MAX_ITERATIONS,
    DEFAULT_MAX_OUTPUT_BYTES,
    DEFAULT_MAX_REQUESTS,
    DEFAULT_MAX_TOOL_CALLS,
    DEFAULT_MAX_WALL_CLOCK_SECONDS,
    ConfigError,
    load_config,
)

_TOML = """[chad]
provider = "lapisllm"
model = "lapis-1"
max_iterations = 5
max_requests = 12
max_tool_calls = 60
max_wall_clock_seconds = 300
max_output_bytes = 500000
log_level = "DEBUG"
"""


class ConfigTests(unittest.TestCase):
    def load_from(self, text: str):
        with tempfile.TemporaryDirectory() as tmp:
            workspace = Path(tmp)
            (workspace / "chad.toml").write_text(text, encoding="utf-8")
            return load_config(workspace_root=workspace)

    def test_defaults_without_config_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = load_config(workspace_root=tmp)
        self.assertEqual(config.workspace_root, Path(tmp).resolve())
        self.assertIsNone(config.provider)
        self.assertIsNone(config.model)
        self.assertEqual(config.max_iterations, DEFAULT_MAX_ITERATIONS)
        self.assertEqual(config.max_requests, DEFAULT_MAX_REQUESTS)
        self.assertEqual(config.max_tool_calls, DEFAULT_MAX_TOOL_CALLS)
        self.assertEqual(config.max_wall_clock_seconds, DEFAULT_MAX_WALL_CLOCK_SECONDS)
        self.assertEqual(config.max_output_bytes, DEFAULT_MAX_OUTPUT_BYTES)
        self.assertEqual(config.log_level, "INFO")

    def test_loads_discovered_config_file(self):
        config = self.load_from(_TOML)
        self.assertEqual(config.provider, "lapisllm")
        self.assertEqual(config.model, "lapis-1")
        self.assertEqual(config.max_iterations, 5)
        self.assertEqual(config.max_requests, 12)
        self.assertEqual(config.max_tool_calls, 60)
        self.assertEqual(config.max_wall_clock_seconds, 300)
        self.assertEqual(config.max_output_bytes, 500000)
        self.assertEqual(config.log_level, "DEBUG")

    def test_discovers_config_in_parent_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            workspace = Path(tmp)
            nested = workspace / "nested" / "deep"
            nested.mkdir(parents=True)
            (workspace / "chad.toml").write_text(
                '[chad]\nprovider = "anthropic"\n', encoding="utf-8"
            )
            config = load_config(workspace_root=nested)
        self.assertEqual(config.provider, "anthropic")

    def test_explicit_config_path_precedence(self):
        with tempfile.TemporaryDirectory() as tmp:
            workspace = Path(tmp)
            (workspace / "chad.toml").write_text(
                '[chad]\nprovider = "discovered"\n', encoding="utf-8"
            )
            explicit = workspace / "explicit.toml"
            explicit.write_text(
                '[chad]\nprovider = "explicit"\nmodel = "m-1"\n', encoding="utf-8"
            )
            config = load_config(workspace_root=workspace, config_path=explicit)
        self.assertEqual(config.provider, "explicit")
        self.assertEqual(config.model, "m-1")

    def test_log_level_is_normalized_to_uppercase(self):
        config = self.load_from('[chad]\nlog_level = "debug"\n')
        self.assertEqual(config.log_level, "DEBUG")

    def test_unknown_keys_are_ignored(self):
        config = self.load_from('[chad]\nfuture_option = true\n')
        self.assertIsNone(config.provider)

    def test_invalid_values_report_the_field(self):
        cases = {
            "provider must be a string": "[chad]\nprovider = 12345\n",
            "model must be non-empty": '[chad]\nmodel = "  "\n',
            "log_level must be known": '[chad]\nlog_level = "LOUD"\n',
            "limit must not be a string": '[chad]\nmax_iterations = "5"\n',
            "limit must not be a float": "[chad]\nmax_requests = 2.5\n",
            "limit must not be a bool": "[chad]\nmax_tool_calls = true\n",
            "limit must not be zero": "[chad]\nmax_wall_clock_seconds = 0\n",
            "limit must not be negative": "[chad]\nmax_output_bytes = -1\n",
        }
        for name, text in cases.items():
            with self.subTest(name=name):
                with self.assertRaises(ConfigError):
                    self.load_from(text)

    def test_error_message_does_not_echo_the_value(self):
        with self.assertRaises(ConfigError) as caught:
            self.load_from("[chad]\nprovider = 12345\n")
        self.assertIn("provider", str(caught.exception))
        self.assertNotIn("12345", str(caught.exception))

    def test_malformed_toml_raises_config_error(self):
        with self.assertRaises(ConfigError):
            self.load_from("[chad\nprovider = ")

    def test_non_table_section_raises_config_error(self):
        with self.assertRaises(ConfigError):
            self.load_from('chad = "not-a-table"\n')

    def test_missing_explicit_config_raises_config_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ConfigError):
                load_config(
                    workspace_root=tmp,
                    config_path=Path(tmp) / "missing.toml",
                )


if __name__ == "__main__":
    unittest.main()
