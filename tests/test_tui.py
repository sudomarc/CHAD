"""Tests for the CHAD TUI shell."""

from __future__ import annotations

import asyncio
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from textual.widgets import Input, Static

from chad.gateway.catalog import CatalogModel, ProviderCatalog

from chad.tui.app import ChadApp, StatusBar, Transcript


class TuiAppTests(unittest.TestCase):
    def test_app_instantiates(self):
        app = ChadApp()
        self.assertIsNone(app.runtime)
        self.assertFalse(app._running)

    def test_app_has_bindings(self):
        app = ChadApp()
        binding_keys = {b.key for b in app.BINDINGS}
        self.assertIn("ctrl+q", binding_keys)
        self.assertIn("ctrl+c", binding_keys)
        self.assertIn("ctrl+l", binding_keys)

    def test_compose_creates_widgets(self):
        asyncio.run(self._mounted())

    async def _mounted(self):
        app = ChadApp()
        async with app.run_test() as pilot:
            transcript = app.query_one("#transcript", Transcript)
            status = app.query_one("#status", StatusBar)
            input_widget = app.query_one("#command-input", Input)
            self.assertIsInstance(transcript, Transcript)
            self.assertIsInstance(status, StatusBar)
            self.assertEqual(input_widget.placeholder, "Type a task and press Enter…")
            self.assertEqual(status.status, "idle")

            # Both timestamps and user text may contain square brackets. They
            # must remain literal text rather than being parsed as Rich markup.
            transcript.add("[bold]literal[/bold] [22:33:54]", kind="user")
            line = transcript.children[-1]
            self.assertIsInstance(line, Static)
            self.assertFalse(line._render_markup)
            self.assertFalse(status._render_markup)
            status.status = "running"
            await pilot.pause()
            self.assertEqual(status.status, "running")

    def test_no_runtime_means_standalone(self):
        app = ChadApp()
        self.assertIsNone(app.runtime)
        self.assertIsNone(app._on_submit)
        self.assertIsNone(app._on_cancel)

    def test_provider_command_fetches_catalog_and_persists_selected_model(self):
        asyncio.run(self._provider_selection())

    async def _provider_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            catalog = ProviderCatalog(
                provider="nvidia",
                provider_name="NVIDIA NIM",
                models=(
                    CatalogModel(
                        id="nvidia/free-model",
                        name="Free model",
                        input_price=0,
                        output_price=0,
                        tool_call=True,
                    ),
                ),
                live_inventory_verified=True,
            )
            app = ChadApp(workspace_root=tmp)
            with patch("chad.tui.app.fetch_provider_catalog", return_value=catalog):
                async with app.run_test() as pilot:
                    command_input = app.query_one("#command-input", Input)
                    command_input.value = "/provider"
                    await pilot.press("enter")
                    await pilot.pause()
                    self.assertEqual(app._provider_catalog, catalog)
                    self.assertEqual(app.current_provider, "nvidia")

                    command_input.value = "/provider use 1"
                    await pilot.press("enter")
                    await pilot.pause()

            config_text = (Path(tmp) / "chad.toml").read_text(encoding="utf-8")
            config = tomllib.loads(config_text)
            self.assertEqual(config["chad"]["provider"], "nvidia")
            self.assertEqual(config["chad"]["model"], "nvidia/free-model")
            self.assertNotIn("NVIDIA_API_KEY", config_text)


if __name__ == "__main__":
    unittest.main()
