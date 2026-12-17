# Agent Runtime Specification

## Responsibility
The runtime coordinates a task from user request to verified outcome. It owns state transitions, model calls, tool dispatch, budgets, cancellation, and final reporting. It does not own terminal rendering or provider-specific HTTP details.

## Core cycle
1. Accept a user task and workspace context.
2. Resolve applicable trusted instructions and relevant repository context.
3. Build a provider request from typed messages and available tool schemas.
4. Receive a model response and validate its structure.
5. If the response requests tools, validate each call, evaluate policy, request approval when required, execute, and append structured results.
6. Re-evaluate until completion, cancellation, or a configured limit.
7. Report actions, changed files, verification results, and remaining uncertainty.

## Required limits
Every run must have configurable maximum iterations, model requests, tool calls, wall-clock duration, output bytes, and concurrency. Defaults must be conservative. Exhaustion must produce an explicit stopped state, not an apparent success.

The limits are maxima, and not checks between two iterations:

- the wall clock is a deadline: it is checked while a request of the provider and a call of tool are pending, and the run stops when it is reached. The report says that the wall clock was exhausted, and not that the run was cancelled;
- the number of the calls of tool never exceeds its limit: the call is refused before it is counted;
- the limit of the output counts the bytes, and the output that is kept — with the text that marks the truncation — never exceeds it;
- the limits are checked where they are given to the runtime: they must be positive and finite, and the counts must be whole numbers.

The budgets are checked in a fixed order: the wall clock, then the iterations, then the requests, then the calls of tool. A run that reaches several budgets at once reports the one that comes first in this order (`src/runtime/budgets.ts`).

The deadline of the wall clock is armed in bounded intervals: a timer of Node accepts a delay of at most 2^31-1 milliseconds, and a longer budget would overflow it. The timer stays referenced while the run is pending, so that a run whose provider waits without a socket still produces its report.

## State model
A task can be pending, running, waiting_for_permission, completed, failed, or cancelled. Invalid transitions must be rejected. A failed tool call is data for the next reasoning step; it must not be silently converted to success.

## Tool-call handling
- Validate tool name and arguments against a registered schema.
- Reject unknown tools and malformed arguments.
- Apply policy before execution.
- Check the signal of the run before the tool starts: a call that crosses the deadline while it waits for its permission must not run with an already aborted signal.
- Execute with timeout and cancellation support.
- Capture exit status, bounded stdout/stderr, duration, and structured metadata.
- Return an explicit error result on failure.
- A cancellation that interrupts a tool ends the run with a cancelled report, and not with a failure of the loop: the call is recorded, so that the history of the session stays valid.

## Provider behavior
The runtime consumes normalized provider responses. It must honor provider capability declarations and never emulate unsupported streaming or tool calling as if native.

## Final response contract
The final report must distinguish actions performed, files changed, checks actually run, results, and unverified items. The runtime must not infer success from a model's claim.
