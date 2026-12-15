# Model Provider Gateway

## Objective
Provide one provider-neutral interface while preserving real provider capabilities and useful provider-specific diagnostics.

## Contract
The gateway should define typed request, message, response, tool-call, usage, error, and capability models. Provider adapters translate between those contracts and vendor APIs.

## Capabilities
Capabilities must be explicit per model: streaming, tool calling, vision, structured output, context limit, and supported modalities. Unknown capability values remain unknown; do not assume support.

The capabilities are read before the request: a provider that does not
declare that it can call tools receives no tool schema, and a provider that
does not declare that it can stream is asked for a completed response. The
runtime never assumes a capability that the provider did not announce.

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

The rule is enforced by the code: the base class of the adapters has no
default streaming, so an adapter that does not implement `streamRequest`
cannot inherit a simulated one. The runtime then asks the provider for a
completed response and shows it as it is: no `model_stream_chunk` event is
emitted for a provider that has no native stream.

## Errors and retries
Normalize authentication, rate-limit, timeout, invalid-request, unavailable-model, and provider-server errors. Retry only transient failures, with bounded backoff and no duplicate tool execution.

The normalization is in the code: every adapter turns its failure into a
`ProviderError` that carries a kind — `authentication`, `permission`,
`rate_limit`, `timeout`, `invalid_request`, `invalid_response`,
`unavailable_model`, `server`, `network` or `unknown`. The runtime reports
the kind of the failure, so a refused key and a rate limit are told apart
without reading the message of the provider. `isRetryableProviderError()`
tells the failures that can be tried again: a rate limit, a failure of the
provider, a timeout and a failure of the network. A refused key and a
refused request are not retried: the same request would fail the same way.

The body of the answer of a provider can repeat the key in the error: the
adapter redacts it before the failure is built.

The reading of the body is kept apart from the transport: an answer that is
not valid JSON is a failure of the answer (`invalid_response`), and not a
failure of the network. The same holds for a stream whose connection breaks
in the middle of the answer: the failure is normalized like every other
failure, and the events that were sent before it are kept.

## The fake provider
The fake provider is the provider of the tests and of the `--provider fake`
mode. It answers what the test wrote, without any key and without any
network: a text, a list of calls of tool, a failure, or the events of a
stream.

The fake never builds a stream from a completed response. A stream is a list
of events that the test writes, and the fake sends them as they are. A fake
without a written stream has no stream at all, and it says so in its
capabilities: the runtime then asks it for a completed response.

## The contract of the providers
Every provider answers in its own format, but the runtime sees one format: a
text, a list of calls of tool, a usage and a reason to stop. The suite
`tests/provider-contract.test.ts` runs the same expectations against every
adapter, with a mocked HTTP answer: the normalization of the answer, the
normalization of the failures, the redaction of the key and the declaration
of the capabilities. No key and no network are needed.

## Credentials
Load secrets from environment variables or an OS credential store. Never store them in repository config, session history, telemetry, or logs. Configuration files may contain environment-variable references, not secret values.

### Credential file of the user

CHAD keeps the API keys in a file of the user's configuration directory,
outside any repository:

```
~/.config/chad/credentials.json
```

`XDG_CONFIG_HOME` is honoured when it is set. The file is written with the
mode `0600` and its directory with the mode `0700`: only the user can read
the keys. The file has the shape:

```json
{
  "openai": "sk-..."
}
```

The variable of the environment has the priority over the saved key
(`OPENAI_API_KEY` wins over the key saved for `openai`), so a key can be
overridden for a single run. A key is never written to `chad.toml`, to a
session history or to a log line, and it is never displayed again after it
has been typed.

The terminal interface asks for the key of a provider that has none when the
provider is selected with `/provider`. The key is then written to the
credential file and used by the next turns and by the next `chad run`.

The save of a key is protected by a lock file, so two instances that write at
the same time keep both keys. A file that cannot be parsed is reported
without repeating its content: the message of the parser can contain the key
that failed to parse. Repair or delete the file, then try again.

A file that usually holds a secret (`.env`, a private key, a registry token)
is never read by the tools: the read-only policy lets the model read the
files of the workspace without a confirmation, and the content of such a file
would end up in the context of the model. The read tool refuses them, the
search tools skip them — the name and the canonical target of every file are
checked, so an alias that points to a secret is skipped too — and they are
excluded from the patches of `git diff`.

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

The terminal interface is an Ink application connected to the agent runtime: the
provider that is selected in the interface is the one that runs the tasks, and
the selection is written to `chad.toml` for the subsequent `chad run`
commands.

## Interactive model browser

The Ink TUI supports these slash commands:

- `/provider` opens the interactive list of the providers. The list shows the
  current provider and where the credential of each of them comes from: the
  environment, the stored file, or nowhere.
- `/provider <name>` selects a provider directly, without opening the list.
- `/models` browses the catalogue of the current provider. Each model is shown
  with its name and its price category (`FREE`, `PAID`, `UNKNOWN`).
- `/model <id>` sets a model manually.

When the selected provider has no credential, the interface asks for its API
key and stores it outside the repository, in `~/.config/chad/credentials.json`
(mode `0600`). The environment variable of the provider keeps the priority over
the stored key: a key that comes from the environment is available only while
the environment holds it, and it is not stored.

Provider model prices are sourced from Models.dev and expressed in USD per million tokens. Models with zero input and output prices are grouped as free; priced models are grouped as paid; missing or partial pricing is grouped as unknown. The catalogue is reference metadata, not a live quote for a user's account or plan.

NVIDIA model IDs are also fetched from the public NIM API Catalog `GET /v1/models` endpoint. Those live IDs are joined with Models.dev price metadata; a live model without a matching price record remains unknown. A zero price for NVIDIA represents a trial/prototyping offer subject to eligibility and limits; production use may require an NVIDIA AI Enterprise license.

The selected provider and model are saved without storing API keys. The provider
selection also removes the model of the previous provider, in a single write:
a provider never keeps the model of another one.
