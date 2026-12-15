# Tools and Permission Model

## Tool contract
Every tool declares a stable identifier, purpose, validated input schema, structured output, risk classification, timeout, and permission requirement. Tool implementations must be independently testable.

## The failure of a tool
A tool that fails says why, and the reason reaches the model: the message that goes back to the provider carries the error of the tool, and not an empty output. An empty message tells the model that the tool returned nothing, and the next turn cannot build on the failure.

The same holds for the calls that never ran: the refusal of the arguments, the refusal of the user, the refusal of the policy, a tool that is not registered, and a call that the provider could not build. Each one is reported to the model with its reason.

The reason why the provider stopped is honoured too: a response that stopped because of an error ends the run as a failure, and a response that was cut short ends the run as stopped — not as a success. The calls of a response that was cut short are not executed. The reason travels with the stream: a stream that was cut by the limit of the tokens is not a finished answer (`src/gateway/stop-reason.ts`).

## Initial tool groups
- Filesystem: list, read, create, edit, move, delete.
- Search: filename/glob and content search.
- Terminal: process execution and lifecycle.
- Git: status, diff, log, branch inspection.
- Validation: test, lint, type-check command execution.

## Permission levels
- **Read-only:** inspect workspace content and metadata.
- **Ask:** request approval for modifications, process execution, network access, or other policy-sensitive operations.
- **Policy-authorized:** perform only actions explicitly covered by a user-configured policy.

No mode grants unrestricted access by default. Destructive actions, writes outside the workspace, credential access, privilege escalation, and external side effects require explicit safeguards.

## Workspace boundaries
Resolve paths canonically and reject traversal, symlink escapes, and paths outside configured roots unless separately authorized. Re-check boundaries at execution time to reduce time-of-check/time-of-use risks.

## Shell execution
Do not construct shell commands by concatenating untrusted strings. Prefer argument arrays and explicit working directories. If a shell is required, make the shell boundary explicit, bound output/runtime, and apply policy to the actual command.

## Approval UX
Approval requests must show the exact action, target paths/command, reason, and scope of authorization. A one-time approval must not silently become permanent permission.

An approval is scoped to one call: a batch of calls asks once for every call, and the answer to one call never covers another. The policy is deny by default, a tool that is not registered is never executed, and a denial of the policy is not an approval the user can give.

A rule that carries patterns — a path, a branch, a file — is more specific than a rule that names only the tool: the most specific rule that matches wins, whatever the order of the rules is. The decision is deterministic: the same rules and the same arguments always give the same answer.

## The secrets of the events
The events of the runtime travel to the clients and to the session history. The arguments of a call are redacted before they enter an event: a password, a token, or the content of a file that holds a key never travels with a `tool_requested` or a `permission_required` event (`src/security/redaction.ts`).

The tool itself receives the real arguments, and so does the user who approves the call: a redacted command would hide what it does.

## Isolation
A permission prompt is not a sandbox. Any sandbox claim must identify the OS mechanism, isolation boundary, network policy, filesystem policy, and tested limitations.
