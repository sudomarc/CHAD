# Model Provider Gateway

## Objective
Provide one provider-neutral interface while preserving real provider capabilities and useful provider-specific diagnostics.

## Contract
The gateway should define typed request, message, response, tool-call, usage, error, and capability models. Provider adapters translate between those contracts and vendor APIs.

## Capabilities
Capabilities must be explicit per model: streaming, tool calling, vision, structured output, context limit, and supported modalities. Unknown capability values remain unknown; do not assume support.

## Adapters
Initial adapter candidates:
- LapisLLM
- OpenAI
- Anthropic
- Google Gemini
- NVIDIA NIM (hosted API Catalog, OpenAI-compatible)

Each adapter is independently testable with mocked HTTP/API responses. Live integration tests are opt-in and require credentials.

## Streaming
Use native provider streaming when available. If unavailable, return a completed response and communicate that limitation. Never split a completed response into fake token events.

## Errors and retries
Normalize authentication, rate-limit, timeout, invalid-request, unavailable-model, and provider-server errors. Retry only transient failures, with bounded backoff and no duplicate tool execution.

## Credentials
Load secrets from environment variables or an OS credential store. Never store them in repository config, session history, telemetry, or logs. Configuration files may contain environment-variable references, not secret values.

## Model selection
Allow provider/model selection at session and task level. Routing by task type is a later capability and must remain transparent to the user.

## NVIDIA NIM API Catalog

The hosted NVIDIA API Catalog uses the OpenAI-compatible Chat Completions API.
CHAD's `nvidia` provider reuses that request contract with the fixed base URL
`https://integrate.api.nvidia.com/v1` and reads credentials only from
`NVIDIA_API_KEY`.

Example `chad.toml`:

```toml
[chad]
provider = "nvidia"
model = "nvidia/nemotron-3.5-lightning-30b-a3b"
```

Set `NVIDIA_API_KEY` in the environment before running CHAD. Never put the
secret in `chad.toml`, source control, command history, or logs. The model ID
above is an example from NVIDIA's catalog; check the catalog for current model
availability and model-specific tool-calling support.

CHAD currently sends non-streaming Chat Completions requests. NVIDIA's hosted
catalog supports streaming too, but CHAD's provider contract currently returns
completed responses only.

The current TUI is still a standalone shell. Provider configuration is used by
`chad run`; it does not yet make `chad tui` execute agent tasks.
