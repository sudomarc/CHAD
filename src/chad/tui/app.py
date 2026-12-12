"""CHAD terminal UI shell (Textual).

Provides a transcript view, user input, a status line, and cancellation.
The shell is runtime-agnostic: an optional ``runtime`` object may be attached
later (issue #81 connects it to the bounded agent runtime). Without a
runtime, the shell runs in standalone mode and echoes user input.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import ClassVar

from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Vertical, VerticalScroll
from textual.reactive import reactive
from textual.widgets import Footer, Header, Input, Static

from chad.config import ConfigError, resolve_config_path, save_provider_model
from chad.gateway.catalog import (
    SUPPORTED_CATALOG_PROVIDERS,
    CatalogError,
    CatalogModel,
    ProviderCatalog,
    fetch_provider_catalog,
)


def _now() -> str:
    return datetime.now().strftime("%H:%M:%S")


class Transcript(VerticalScroll):
    """Scrollable, read-only transcript of messages."""

    DEFAULT_CSS = """
    Transcript {
        height: 1fr;
        border: solid $primary-lighten-3;
        padding: 1;
    }
    Transcript > Static {
        width: 1fr;
        padding: 0 0 1 0;
    }
    Transcript .user {
        color: $text;
    }
    Transcript .system {
        color: $warning;
        text-style: italic;
    }
    Transcript .runtime {
        color: $success;
    }
    Transcript .error {
        color: $error;
    }
    """

    def add(self, text: str, kind: str = "system") -> None:
        stamp = f"[{_now()}]"
        line = Static(f"{stamp}  {text}", classes=kind, expand=True, markup=False)
        self.mount(line)
        self.scroll_end(animate=False)


class StatusBar(Static):
    """Status line showing the current runtime state."""

    DEFAULT_CSS = """
    StatusBar {
        height: 1;
        color: $text-muted;
        padding: 0 1;
    }
    StatusBar.running {
        color: $success;
    }
    StatusBar.waiting {
        color: $warning;
    }
    StatusBar.error {
        color: $error;
    }
    """

    status = reactive("idle")

    def watch_status(self, status: str) -> None:
        self.remove_class("running", "waiting", "error")
        if status in {"running", "waiting", "error"}:
            self.add_class(status)
        stamp = f"[{_now()}]"
        self.update(f"{stamp}  status: {status}")


class ChadApp(App):
    """CHAD TUI application.

    Attributes:
        runtime: optional runtime object with ``submit(task)`` and ``cancel()``
            methods. When absent, input is echoed in the transcript.
    """

    CSS = """
    Screen {
        layout: vertical;
    }
    #transcript {
        height: 1fr;
        border: solid $primary-lighten-3;
        padding: 1;
    }
    #status {
        height: 1;
        color: $text-muted;
        padding: 0 1;
    }
    #input-container {
        height: 3;
        padding: 0 1;
    }
    #command-input {
        width: 1fr;
    }
    #actions {
        height: auto;
        align: right middle;
    }
    Button {
        margin: 0 1;
    }
    """

    BINDINGS: ClassVar[
        list[Binding | tuple[str, str] | tuple[str, str, str]]
    ] = [
        Binding("ctrl+q", "quit", "Quit", show=True),
        Binding("ctrl+c", "cancel", "Cancel", show=True),
        Binding("ctrl+l", "clear", "Clear", show=True),
    ]

    def __init__(
        self,
        runtime: object | None = None,
        on_submit: Callable[[str], None] | None = None,
        on_cancel: Callable[[], None] | None = None,
        provider: str | None = None,
        model: str | None = None,
        workspace_root: str | Path | None = None,
        config_path: str | Path | None = None,
    ) -> None:
        super().__init__()
        self.runtime = runtime
        self._on_submit = on_submit
        self._on_cancel = on_cancel
        self._running = False
        self.current_provider = provider
        self.current_model = model
        self.workspace_root = workspace_root
        self.config_path = config_path
        self._provider_catalog: ProviderCatalog | None = None

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        yield Transcript(id="transcript")
        # Status timestamps use square brackets; keep them out of Rich markup.
        yield StatusBar(id="status", markup=False)
        with Vertical(id="input-container"):
            yield Input(placeholder="Type a task and press Enter…", id="command-input")
        yield Footer()

    def on_mount(self) -> None:
        input_widget = self.query_one("#command-input", Input)
        input_widget.focus()
        transcript = self.query_one("#transcript", Transcript)
        status = self.query_one("#status", StatusBar)
        transcript.add(
            "CHAD TUI shell ready. Use /provider to browse model prices and select a model.",
            kind="system",
        )
        if self.current_provider:
            selected = f" / {self.current_model}" if self.current_model else ""
            transcript.add(
                f"Configured provider: {self.current_provider}{selected}",
                kind="system",
            )
        status.status = "idle"

    # --- input handling -------------------------------------------------

    async def on_input_submitted(self, event: Input.Submitted) -> None:
        text = event.value.strip()
        if not text:
            return
        event.input.value = ""
        transcript = self.query_one("#transcript", Transcript)
        transcript.add(text, kind="user")
        if text.startswith("/"):
            await self._handle_slash_command(text)
            return
        self._dispatch(text)

    async def _handle_slash_command(self, command: str) -> None:
        parts = command.split()
        name = parts[0][1:].lower()
        arguments = parts[1:]

        if name in {"help", "?"}:
            self.query_one("#transcript", Transcript).add(
                "/provider [provider]  Browse models and prices.\n"
                "/provider providers   List supported catalogues.\n"
                "/provider use <n>     Save a model from the latest catalogue.\n"
                "/help                 Show this help.",
                kind="system",
            )
            return
        if name != "provider":
            self.query_one("#transcript", Transcript).add(
                f"Unknown command: {parts[0]}. Type /help.",
                kind="error",
            )
            return

        await self._handle_provider_command(arguments)

    async def _handle_provider_command(self, arguments: list[str]) -> None:
        transcript = self.query_one("#transcript", Transcript)

        if arguments and arguments[0].lower() == "providers":
            lines = ["Available model catalogues:"]
            for provider_id, provider_name in SUPPORTED_CATALOG_PROVIDERS.items():
                suffix = " (price catalogue unavailable)" if provider_id == "lapisllm" else ""
                lines.append(f"  {provider_id:<10} {provider_name}{suffix}")
            lines.append("Open one with /provider <provider>.")
            transcript.add("\n".join(lines), kind="system")
            return

        if arguments and arguments[0].lower() == "use":
            if self._provider_catalog is None:
                transcript.add(
                    "Load a model list first: /provider or /provider <provider>.",
                    kind="error",
                )
                return
            if len(arguments) != 2:
                transcript.add("Usage: /provider use <number-or-model-id>", kind="error")
                return

            selected: CatalogModel | None = None
            selection = arguments[1]
            if selection.isdigit():
                index = int(selection)
                if 1 <= index <= len(self._provider_catalog.models):
                    selected = self._provider_catalog.models[index - 1]
            else:
                selected = next(
                    (
                        item
                        for item in self._provider_catalog.models
                        if item.id.casefold() == selection.casefold()
                    ),
                    None,
                )

            if selected is None:
                transcript.add(
                    "Model not found in the latest catalogue. Run /provider to refresh it.",
                    kind="error",
                )
                return
            if selected.tool_call is False:
                transcript.add(
                    "This model is marked as not supporting tool calls. CHAD's coding runtime needs tools, so it was not selected.",
                    kind="error",
                )
                return

            try:
                target = resolve_config_path(
                    workspace_root=self.workspace_root,
                    config_path=self.config_path,
                )
                saved = save_provider_model(
                    target,
                    self._provider_catalog.provider,
                    selected.id,
                )
            except ConfigError as exc:
                transcript.add(str(exc), kind="error")
                return

            self.current_provider = self._provider_catalog.provider
            self.current_model = selected.id
            transcript.add(
                f"Saved {self.current_provider} / {selected.id} to {saved}.\n"
                "This selection is used by future chad run commands. "
                "The current TUI is still a standalone shell.",
                kind="runtime",
            )
            return

        if arguments and arguments[0].lower() in {"help", "-h", "--help"}:
            transcript.add(
                "/provider [provider]  Fetch and group models by price.\n"
                "/provider providers   List catalogue providers.\n"
                "/provider use <n>     Save a model from the current list.",
                kind="system",
            )
            return

        provider_id = (
            arguments[0].lower()
            if arguments
            else (self.current_provider or "nvidia")
        )
        if provider_id not in SUPPORTED_CATALOG_PROVIDERS:
            transcript.add(
                f"Unknown catalogue provider '{provider_id}'. Use /provider providers.",
                kind="error",
            )
            return

        if not arguments and not self.current_provider:
            transcript.add(
                "No provider is configured yet; showing NVIDIA NIM by default.",
                kind="system",
            )
        await self._load_provider_catalog(provider_id)

    async def _load_provider_catalog(self, provider_id: str) -> None:
        transcript = self.query_one("#transcript", Transcript)
        status = self.query_one("#status", StatusBar)
        self._provider_catalog = None
        status.status = "running"
        transcript.add(
            f"Fetching {SUPPORTED_CATALOG_PROVIDERS[provider_id]} models and price metadata…",
            kind="system",
        )
        try:
            catalog = await asyncio.to_thread(fetch_provider_catalog, provider_id)
        except CatalogError as exc:
            transcript.add(f"Model catalogue unavailable: {exc}", kind="error")
            status.status = "error"
            return
        finally:
            if status.status != "error":
                status.status = "idle"

        self._provider_catalog = catalog
        self.current_provider = catalog.provider
        lines = [
            f"{catalog.provider_name} — {len(catalog.models)} models",
            "Pricing source: Models.dev · USD per 1M tokens. Prices are reference data, not account-specific quotes.",
        ]
        if catalog.provider == "nvidia":
            lines.append("NVIDIA $0 entries are trial/prototyping access, subject to eligibility and limits; production use may require an NVIDIA AI Enterprise license.")
            if catalog.live_inventory_verified:
                lines.append("Inventory: live NVIDIA API Catalog model list.")
            else:
                lines.append("Inventory: reference catalogue only; live availability was not confirmed.")
                lines.append("NVIDIA free entries are trial/prototyping access, subject to limits and production licensing.")
        else:
            lines.append("Inventory: reference catalogue only; your account's access is not verified.")

        if catalog.warning:
            lines.append(f"Warning: {catalog.warning}")

        groups = (
            ("FREE / $0 per token", "free"),
            ("PAID", "paid"),
            ("PRICE UNKNOWN", "unknown"),
        )
        indexed = list(enumerate(catalog.models, start=1))
        for heading, price_status in groups:
            members = [
                (index, model)
                for index, model in indexed
                if model.price_status == price_status
            ]
            if not members:
                continue
            lines.append(f"\n{heading} ({len(members)})")
            for index, item in members:
                if price_status == "unknown":
                    price = "input/output price unknown"
                else:
                    price = (
                        f"input {item.input_price:g} / output {item.output_price:g} USD per 1M tokens"
                    )
                tools = (
                    "tools: yes"
                    if item.tool_call is True
                    else "tools: no"
                    if item.tool_call is False
                    else "tools: unknown"
                )
                lines.append(f"{index:>3}. {item.name}  [{item.id}]")
                lines.append(f"     {price} · {tools}")

        if catalog.models:
            lines.append("\nSelect a model with /provider use <number>.")
            lines.append("Models marked 'tools: no' cannot be selected for CHAD's coding runtime.")
        transcript.add("\n".join(lines), kind="runtime")

    def _dispatch(self, text: str) -> None:
        status = self.query_one("#status", StatusBar)
        if self.runtime is not None and hasattr(self.runtime, "submit"):
            status.status = "running"
            self._running = True
            try:
                self.runtime.submit(text)
            except Exception as exc:  # noqa: BLE001 - surface to user
                transcript = self.query_one("#transcript", Transcript)
                transcript.add(f"submit error: {exc}", kind="error")
                status.status = "error"
                self._running = False
        elif self._on_submit is not None:
            status.status = "running"
            self._running = True
            try:
                self._on_submit(text)
            except Exception as exc:  # noqa: BLE001
                transcript = self.query_one("#transcript", Transcript)
                transcript.add(f"handler error: {exc}", kind="error")
                status.status = "error"
                self._running = False
        else:
            # Standalone mode: echo the input back as a system message.
            transcript = self.query_one("#transcript", Transcript)
            transcript.add(f"(standalone) received: {text}", kind="system")
            status.status = "idle"

    # --- actions --------------------------------------------------------

    def action_cancel(self) -> None:
        status = self.query_one("#status", StatusBar)
        transcript = self.query_one("#transcript", Transcript)
        if self.runtime is not None and hasattr(self.runtime, "cancel"):
            self.runtime.cancel()
            transcript.add("cancellation requested.", kind="system")
        elif self._on_cancel is not None:
            self._on_cancel()
            transcript.add("cancellation requested.", kind="system")
        else:
            transcript.add("nothing to cancel (standalone mode).", kind="system")
        status.status = "idle"
        self._running = False

    def action_clear(self) -> None:
        transcript = self.query_one("#transcript", Transcript)
        transcript.remove_children()
        transcript.add("transcript cleared.", kind="system")

    def action_quit(self) -> None:  # type: ignore
        self.exit()
