"""NVIDIA NIM hosted API Catalog adapter.

NVIDIA NIM exposes OpenAI-compatible chat completions. Reuse the OpenAI
adapter's request/response mapping while keeping provider identity, endpoint,
and credential name explicit.
"""

from __future__ import annotations

from .openai import OpenAIProvider


class NvidiaNIMProvider(OpenAIProvider):
    """Connect to NVIDIA's hosted NIM API Catalog."""

    name = "nvidia"
    base_url = "https://integrate.api.nvidia.com/v1"
    api_key_env = "NVIDIA_API_KEY"
