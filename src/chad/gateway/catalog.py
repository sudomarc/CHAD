"""Provider model discovery with explicit pricing provenance."""

from __future__ import annotations

import json
import math
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

MODELS_DEV_URL = "https://models.dev/api.json"
NVIDIA_MODELS_URL = "https://integrate.api.nvidia.com/v1/models"

SUPPORTED_CATALOG_PROVIDERS: dict[str, str] = {
    "nvidia": "NVIDIA NIM",
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "google": "Google Gemini",
    "lapisllm": "LapisLLM",
}


class CatalogError(RuntimeError):
    """A provider catalogue could not be loaded or parsed."""


@dataclass(frozen=True)
class CatalogModel:
    """A model entry with explicit, non-inferred pricing metadata."""

    id: str
    name: str
    input_price: float | None = None
    output_price: float | None = None
    tool_call: bool | None = None
    context_limit: int | None = None

    @property
    def price_status(self) -> str:
        """Return free, paid, or unknown from published per-token prices."""
        if self.input_price is None or self.output_price is None:
            return "unknown"
        if self.input_price == 0 and self.output_price == 0:
            return "free"
        return "paid"


@dataclass(frozen=True)
class ProviderCatalog:
    """Models from reference metadata and, where available, live inventory."""

    provider: str
    provider_name: str
    models: tuple[CatalogModel, ...]
    live_inventory_verified: bool | None
    warning: str | None = None


def _get_json(
    url: str,
    timeout: float = 12.0,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "CHAD model catalogue",
        }
        | (headers or {}),
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise CatalogError(f"Catalogue HTTP error ({exc.code}).") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise CatalogError("Catalogue inaccessible (network or timeout).") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise CatalogError("Catalogue response is not valid JSON.") from None

    if not isinstance(payload, dict):
        raise CatalogError("Catalogue response has an unexpected format.")
    return payload


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number < 0:
        return None
    return number


def _parse_models(provider_data: dict[str, Any]) -> dict[str, CatalogModel]:
    raw_models = provider_data.get("models")
    if not isinstance(raw_models, dict):
        raise CatalogError("No model list is published for this provider.")

    parsed: dict[str, CatalogModel] = {}
    for model_id, raw in raw_models.items():
        if not isinstance(model_id, str) or not isinstance(raw, dict):
            continue

        cost = raw.get("cost")
        if not isinstance(cost, dict):
            cost = {}
        limit = raw.get("limit")
        if not isinstance(limit, dict):
            limit = {}

        tool_call = raw.get("tool_call")
        context_limit = limit.get("context")
        parsed[model_id] = CatalogModel(
            id=model_id,
            name=str(raw.get("name") or model_id),
            input_price=_number(cost.get("input")),
            output_price=_number(cost.get("output")),
            tool_call=tool_call if isinstance(tool_call, bool) else None,
            context_limit=(
                context_limit
                if isinstance(context_limit, int)
                and not isinstance(context_limit, bool)
                else None
            ),
        )
    return parsed


def _fetch_nvidia_inventory(timeout: float) -> tuple[str, ...]:
    # Public inventory only: never send the user's NVIDIA API key to this GET.
    payload = _get_json(NVIDIA_MODELS_URL, timeout=timeout)
    data = payload.get("data")
    if not isinstance(data, list):
        raise CatalogError("NVIDIA inventory response has an unexpected format.")

    model_ids: set[str] = set()
    for item in data:
        if not isinstance(item, dict):
            continue
        model_id = item.get("id")
        if isinstance(model_id, str) and model_id.strip():
            model_ids.add(model_id)
    return tuple(sorted(model_ids))


def fetch_provider_catalog(
    provider: str,
    timeout: float = 12.0,
) -> ProviderCatalog:
    """Fetch model pricing metadata and NVIDIA's current public model inventory.

    Models.dev prices are USD per million tokens. A $0 price means only that
    the reference dataset lists no per-token charge for this endpoint. NVIDIA
    trial access remains subject to NVIDIA's terms, eligibility, rate limits,
    and production licensing; it is not an unlimited production entitlement.
    """
    provider_id = provider.strip().lower()
    if provider_id not in SUPPORTED_CATALOG_PROVIDERS:
        raise CatalogError(f"Unsupported provider '{provider_id}'.")

    if provider_id == "lapisllm":
        raise CatalogError(
            "LapisLLM is configured in CHAD, but no public Models.dev price "
            "catalogue is currently available."
        )

    try:
        metadata = _get_json(MODELS_DEV_URL, timeout=timeout)
        provider_data = metadata.get(provider_id)
        if not isinstance(provider_data, dict):
            raise CatalogError(
                f"Models.dev does not publish a catalogue for '{provider_id}'."
            )
        reference_models = _parse_models(provider_data)
        metadata_warning = None
    except CatalogError as exc:
        if provider_id != "nvidia":
            raise
        reference_models = {}
        metadata_warning = f"Pricing metadata unavailable: {exc}"

    live_verified: bool | None = None
    warning = metadata_warning

    if provider_id == "nvidia":
        try:
            live_ids = _fetch_nvidia_inventory(timeout)
            live_verified = True
        except CatalogError as exc:
            live_ids = ()
            live_verified = False
            inventory_warning = (
                f"Live NVIDIA inventory unavailable: {exc} "
                "Only reference catalogue entries are shown."
            )
            warning = (
                f"{warning}; {inventory_warning}"
                if warning
                else inventory_warning
            )

        if live_verified:
            models = tuple(
                reference_models.get(
                    model_id,
                    CatalogModel(id=model_id, name=model_id),
                )
                for model_id in live_ids
            )
        else:
            models = tuple(reference_models.values())
    else:
        models = tuple(reference_models.values())

    models = tuple(
        sorted(
            models,
            key=lambda model: (
                {"free": 0, "paid": 1, "unknown": 2}[model.price_status],
                model.name.casefold(),
                model.id,
            ),
        )
    )
    if not models and not warning:
        warning = "No models are published for this provider."

    return ProviderCatalog(
        provider=provider_id,
        provider_name=SUPPORTED_CATALOG_PROVIDERS[provider_id],
        models=models,
        live_inventory_verified=live_verified,
        warning=warning,
    )
