"""Tests for provider model catalogue discovery and price classification."""

from __future__ import annotations

import unittest
from unittest.mock import patch

from chad.gateway.catalog import (
    MODELS_DEV_URL,
    NVIDIA_MODELS_URL,
    CatalogError,
    fetch_provider_catalog,
)


class ProviderCatalogTests(unittest.TestCase):
    @patch("chad.gateway.catalog._get_json")
    def test_nvidia_uses_live_inventory_and_keeps_unknown_prices_unknown(self, get_json):
        get_json.side_effect = [
            {
                "nvidia": {
                    "name": "NVIDIA",
                    "models": {
                        "nvidia/free-model": {
                            "name": "Free model",
                            "cost": {"input": 0, "output": 0},
                            "tool_call": True,
                        },
                        "nvidia/paid-model": {
                            "name": "Paid model",
                            "cost": {"input": 0.2, "output": 0.8},
                            "tool_call": True,
                        },
                    },
                }
            },
            {
                "data": [
                    {"id": "nvidia/free-model"},
                    {"id": "nvidia/unknown-model"},
                ]
            },
        ]

        catalog = fetch_provider_catalog("nvidia")

        self.assertTrue(catalog.live_inventory_verified)
        self.assertEqual(
            [model.id for model in catalog.models],
            ["nvidia/free-model", "nvidia/unknown-model"],
        )
        self.assertEqual(catalog.models[0].price_status, "free")
        self.assertEqual(catalog.models[1].price_status, "unknown")
        self.assertEqual(get_json.call_args_list[0].args[0], MODELS_DEV_URL)
        self.assertEqual(get_json.call_args_list[1].args[0], NVIDIA_MODELS_URL)

    @patch("chad.gateway.catalog._get_json")
    def test_paid_and_free_are_classified_from_both_token_prices(self, get_json):
        get_json.return_value = {
            "openai": {
                "models": {
                    "free": {"name": "Free", "cost": {"input": 0, "output": 0}},
                    "paid": {"name": "Paid", "cost": {"input": 1.25, "output": 5}},
                    "partial": {"name": "Partial", "cost": {"input": 0}},
                }
            }
        }

        catalog = fetch_provider_catalog("openai")

        self.assertIsNone(catalog.live_inventory_verified)
        self.assertEqual(
            {model.id: model.price_status for model in catalog.models},
            {"free": "free", "paid": "paid", "partial": "unknown"},
        )

    @patch("chad.gateway.catalog._get_json")
    def test_nvidia_catalog_falls_back_to_reference_metadata_when_live_list_fails(
        self, get_json
    ):
        get_json.side_effect = [
            {"nvidia": {"models": {"nvidia/reference": {"name": "Reference"}}}},
            CatalogError("offline"),
        ]

        catalog = fetch_provider_catalog("nvidia")

        self.assertFalse(catalog.live_inventory_verified)
        self.assertEqual([model.id for model in catalog.models], ["nvidia/reference"])
        self.assertIn("Live NVIDIA inventory unavailable", catalog.warning or "")
        self.assertEqual(catalog.models[0].price_status, "unknown")

    def test_lapisllm_without_public_catalogue_reports_limitation(self):
        with self.assertRaisesRegex(CatalogError, "no public Models.dev"):
            fetch_provider_catalog("lapisllm")

    @patch("chad.gateway.catalog._get_json")
    def test_catalogue_http_failure_for_non_nvidia_provider_is_reported(self, get_json):
        get_json.side_effect = CatalogError("offline")
        with self.assertRaisesRegex(CatalogError, "offline"):
            fetch_provider_catalog("openai")


if __name__ == "__main__":
    unittest.main()
