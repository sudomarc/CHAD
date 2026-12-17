/**
 * The schemas of the contracts of the domain.
 *
 * The schemas are the source of the types: the TypeScript types are
 * derived from them, and the two cannot drift. A contract that crosses
 * a boundary — the answer of a provider, a record of the persistence,
 * an event — is parsed with its schema, and a value that does not match
 * is refused where it enters, and not three layers later.
 *
 * The contracts hold no provider-specific HTTP object: the shape of the
 * answer of a provider is the shape of the domain, and not the shape of
 * a JSON of a vendor.
 */

import { z } from 'zod';

// ============================================================================
// Identifiers
// ============================================================================

export const TaskIdSchema = z.string();
export type TaskId = z.infer<typeof TaskIdSchema>;

export const SessionIdSchema = z.string();
export type SessionId = z.infer<typeof SessionIdSchema>;

export const ToolCallIdSchema = z.string();
export type ToolCallId = z.infer<typeof ToolCallIdSchema>;

export const MessageIdSchema = z.string();
export type MessageId = z.infer<typeof MessageIdSchema>;

export const ProviderNameSchema = z.string();
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const ModelNameSchema = z.string();
export type ModelName = z.infer<typeof ModelNameSchema>;

/**
 * A time, in ISO 8601.
 *
 * The times of the persistence are read back as dates: a row that holds
 * something else than a time is a corrupted record, and it is reported
 * where it is read.
 */
export const IsoDateTimeSchema = z.iso.datetime();
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

// ============================================================================
// Messages and tool calls
// ============================================================================

/** The role of a message of the conversation. */
export const RoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);
export type Role = z.infer<typeof RoleSchema>;

/**
 * A call of a tool.
 *
 * The error is set when the call cannot be executed, for example when
 * the streamed arguments are not valid JSON. The runtime reports the
 * error as the result of the call instead of running the tool.
 */
const ToolCallObject = z.object({
  id: ToolCallIdSchema,
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).readonly(),
  error: z.string().optional(),
});

export const ToolCallSchema = ToolCallObject.readonly();
export type ToolCall = z.infer<typeof ToolCallSchema>;

/** A call of a tool that is still being streamed: every field may be missing. */
export const PartialToolCallSchema = ToolCallObject.partial().readonly();
export type PartialToolCall = z.infer<typeof PartialToolCallSchema>;

/**
 * The change a tool made to a file.
 *
 * The content before and after the change is carried by the result of the
 * tool, not by the text of the result: the conversation that is sent to the
 * model keeps the summary of the tool, and the interface can show the
 * changed lines without sending them twice.
 */
export const ToolDiffSchema = z
  .object({
    /** Path of the file, as the tool received it. */
    path: z.string(),
    /** Content of the file before the change; empty when the file was created. */
    before: z.string(),
    /** Content of the file after the change. */
    after: z.string(),
    /** True when a side of the change was cut because it was too large. */
    truncated: z.boolean().optional(),
    /**
     * True when the content before the change could not be read.
     *
     * A file that cannot be read can still be written: the change then says
     * that the previous content is unknown, instead of showing an empty file
     * that was never there.
     */
    beforeUnavailable: z.boolean().optional(),
  })
  .readonly();
export type ToolDiff = z.infer<typeof ToolDiffSchema>;

/** The result of a call of a tool. */
export const ToolResultSchema = z
  .object({
    toolCallId: ToolCallIdSchema,
    name: z.string(),
    output: z.string().optional(),
    error: z.string().optional(),
    /** The change the tool made to a file, when it made one. */
    diff: ToolDiffSchema.optional(),
    /** The command that the tool ran, when it ran one. */
    command: z.string().optional(),
    /** The exit code of the process, when the tool ran one. */
    exitCode: z.number().int().optional(),
    /** The number of bytes of the output, before the bound of the tool. */
    outputLength: z.number().int().nonnegative().optional(),
    /** Whether the tool cut the output, and said so. */
    truncated: z.boolean().optional(),
  })
  .readonly();
export type ToolResult = z.infer<typeof ToolResultSchema>;

/** A message of the conversation. */
export const MessageSchema = z
  .object({
    id: MessageIdSchema,
    role: RoleSchema,
    content: z.string(),
    toolCalls: z.array(ToolCallSchema).readonly().optional(),
    toolCallId: ToolCallIdSchema.optional(),
  })
  .readonly();
export type Message = z.infer<typeof MessageSchema>;

// ============================================================================
// Tasks and sessions
// ============================================================================

/** The status of a task. */
export const TaskStatusSchema = z.enum([
  'pending',
  'running',
  'waiting_for_permission',
  'completed',
  'failed',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** The data of a task, as it is stored. */
export const TaskRecordSchema = z
  .object({
    id: TaskIdSchema,
    description: z.string(),
    status: TaskStatusSchema,
    /** The time of the creation, in ISO 8601. */
    createdAt: IsoDateTimeSchema,
    /** The time of the last change, in ISO 8601. */
    updatedAt: IsoDateTimeSchema,
  })
  .readonly();
export type TaskRecord = z.infer<typeof TaskRecordSchema>;

/** The data of a session, as it is stored. */
export const SessionRecordSchema = z
  .object({
    id: SessionIdSchema,
    provider: ProviderNameSchema,
    model: ModelNameSchema,
    /** The time of the creation, in ISO 8601. */
    createdAt: IsoDateTimeSchema,
  })
  .readonly();
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

// ============================================================================
// Permissions
// ============================================================================

/** The risk of a tool. */
export const ToolRiskSchema = z.enum(['read', 'write', 'execute', 'dangerous']);
export type ToolRisk = z.infer<typeof ToolRiskSchema>;

/** A tool call that requires an interactive decision from the user. */
export const PermissionRequestSchema = z
  .object({
    tool: z.string(),
    toolCallId: ToolCallIdSchema,
    arguments: z.record(z.string(), z.unknown()).readonly(),
    risk: ToolRiskSchema,
  })
  .readonly();
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

// ============================================================================
// The report of a run
// ============================================================================

/** Something the run did. */
export const ActionPerformedSchema = z
  .object({
    kind: z.enum(['model_request', 'tool_call', 'notice']),
    target: z.string(),
    ok: z.boolean(),
    detail: z.string(),
  })
  .readonly();
export type ActionPerformed = z.infer<typeof ActionPerformedSchema>;

/** The report of a run. */
export const TaskReportSchema = z
  .object({
    taskId: TaskIdSchema,
    status: TaskStatusSchema,
    outcome: z.enum(['completed', 'failed', 'cancelled', 'waiting_for_permission', 'stopped']),
    iterations: z.number().int().nonnegative(),
    requests: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    wallClockSeconds: z.number().nonnegative(),
    actions: z.array(ActionPerformedSchema),
    filesChanged: z.array(z.string()),
    checksRun: z.array(z.string()),
    unverified: z.array(z.string()),
    results: z.array(ToolResultSchema),
    error: z.string().optional(),
  })
  .readonly();
export type TaskReport = z.infer<typeof TaskReportSchema>;

// ============================================================================
// The gateway
// ============================================================================

/** The number of tokens of a request or of an answer. */
export const UsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  })
  .readonly();
export type Usage = z.infer<typeof UsageSchema>;

/** The reason why a provider stopped. */
export const StopReasonSchema = z.enum(['end_turn', 'max_tokens', 'tool_use', 'error']);
export type StopReason = z.infer<typeof StopReasonSchema>;

/** The schema of the arguments of a tool, as the provider receives it. */
export const ToolSchemaSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    inputSchema: z.record(z.string(), z.unknown()).readonly(),
  })
  .readonly();
export type ToolSchema = z.infer<typeof ToolSchemaSchema>;

/** A request of the model. */
export const ModelRequestSchema = z
  .object({
    model: ModelNameSchema,
    messages: z.array(MessageSchema),
    tools: z.array(ToolSchemaSchema),
  })
  .readonly();
export type ModelRequest = z.infer<typeof ModelRequestSchema>;

/** The answer of the model. */
export const ModelResponseSchema = z
  .object({
    content: z.string(),
    toolCalls: z.array(ToolCallSchema),
    usage: UsageSchema.optional(),
    stopReason: StopReasonSchema,
    model: ModelNameSchema,
  })
  .readonly();
export type ModelResponse = z.infer<typeof ModelResponseSchema>;

/** What a provider can do with a model. */
export const ProviderCapabilitiesSchema = z
  .object({
    model: ModelNameSchema,
    provider: ProviderNameSchema,
    streaming: z.boolean(),
    toolCalling: z.boolean(),
    vision: z.boolean(),
    structuredOutput: z.boolean(),
    maxTokens: z.number().int().positive(),
    contextWindow: z.number().int().positive(),
  })
  .readonly();
export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;

// ============================================================================
// The payloads of the events
// ============================================================================

export const UserMessageAcceptedPayloadSchema = z
  .object({
    task: z.string(),
    taskId: TaskIdSchema,
  })
  .readonly();

export const ModelRequestStartedPayloadSchema = z
  .object({
    request: z.number().int().nonnegative(),
    model: ModelNameSchema,
    provider: ProviderNameSchema,
    messagesCount: z.number().int().nonnegative(),
    toolsCount: z.number().int().nonnegative(),
  })
  .readonly();

export const ModelStreamChunkPayloadSchema = z
  .object({
    text: z.string(),
  })
  .readonly();

export const ModelResponseReceivedPayloadSchema = z
  .object({
    request: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    contentLength: z.number().int().nonnegative(),
    content: z.string().optional(),
    error: z.string().optional(),
    usage: UsageSchema.optional(),
  })
  .readonly();

export const ToolRequestedPayloadSchema = z
  .object({
    tool: z.string(),
    toolCallId: ToolCallIdSchema,
    arguments: z.record(z.string(), z.unknown()).readonly(),
  })
  .readonly();

export const PermissionRequiredPayloadSchema = z
  .object({
    tool: z.string(),
    toolCallId: ToolCallIdSchema,
    arguments: z.record(z.string(), z.unknown()).readonly(),
    risk: ToolRiskSchema,
    /** `ask` waits for an interactive decision; `deny` is refused by policy. */
    decision: z.enum(['ask', 'deny']),
  })
  .readonly();

export const ToolCompletedPayloadSchema = z
  .object({
    tool: z.string(),
    toolCallId: ToolCallIdSchema,
    ok: z.boolean(),
    error: z.string().optional(),
    /** Tool output, truncated to a preview length for transport. */
    output: z.string().optional(),
    /** Full length of the tool output, in characters. */
    outputLength: z.number().int().nonnegative().optional(),
    /** The change the tool made to a file, when it made one. */
    diff: ToolDiffSchema.optional(),
    durationMs: z.number().int().nonnegative(),
  })
  .readonly();

export const IterationCompletedPayloadSchema = z
  .object({
    iteration: z.number().int().nonnegative(),
    toolCallsInIteration: z.number().int().nonnegative(),
    remainingBudget: z
      .object({
        iterations: z.number().int(),
        requests: z.number().int(),
        toolCalls: z.number().int(),
      })
      .readonly(),
  })
  .readonly();

export const TaskFinishedPayloadSchema = z
  .object({
    report: TaskReportSchema,
  })
  .readonly();

export const TaskFailedPayloadSchema = z
  .object({
    taskId: TaskIdSchema,
    error: z.string(),
    status: TaskStatusSchema,
  })
  .readonly();

export const TaskCancelledPayloadSchema = z
  .object({
    taskId: TaskIdSchema,
    reason: z.string(),
  })
  .readonly();

/**
 * The reasons why a value does not match a schema, in one line.
 *
 * The reason names the field that does not match: a value that is
 * refused is refused for a reason that can be read.
 */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}
