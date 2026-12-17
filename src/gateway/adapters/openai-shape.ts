/**
 * The shape of the answers of the OpenAI-compatible APIs.
 *
 * The shape belongs to the provider, and not to the domain: it lives in
 * the adapter, and it is parsed before it becomes the contract of the
 * domain. The answer of a provider that does not match this shape is
 * refused, and not read field by field.
 *
 * The answer and the fragment of the stream are two shapes: an answer
 * carries the message of the model, and a fragment carries the `delta`
 * that follows it. A shape that accepts the other one accepts an answer
 * without a message — and reports an empty answer as a success.
 */

import { z } from 'zod';

/** A call of a tool, as the OpenAI-compatible APIs write it. */
export const OpenAIToolCallSchema = z.object({
  id: z.string().optional(),
  /** The index of the call in the stream; it is not sent with every fragment. */
  index: z.number().optional(),
  type: z.string().optional(),
  function: z.object({
    name: z.string(),
    arguments: z.string(),
  }),
});

/**
 * A fragment of a call of a tool, as the OpenAI-compatible APIs write it.
 *
 * The name and the arguments of the call are sent in fragments: the first
 * fragment carries the name, the next ones carry the arguments. A fragment
 * that is missing both is refused.
 */
export const OpenAIStreamToolCallSchema = z.object({
  id: z.string().optional(),
  index: z.number().optional(),
  type: z.string().optional(),
  function: z.object({
    name: z.string().optional(),
    arguments: z.string().optional(),
  }),
});

/** The message of the model, as the OpenAI-compatible APIs write it. */
const OpenAIMessageSchema = z.object({
  content: z.string().nullable().optional(),
  tool_calls: z.array(OpenAIToolCallSchema).optional(),
});

/** The delta of a fragment of the stream. */
const OpenAIDeltaSchema = z.object({
  content: z.string().nullable().optional(),
  tool_calls: z.array(OpenAIStreamToolCallSchema).optional(),
});

/** The usage of an answer or of a fragment. */
const OpenAIUsageSchema = z
  .object({
    prompt_tokens: z.number().optional(),
    completion_tokens: z.number().optional(),
  })
  // The documented shape of the fragments allows a null usage: a
  // fragment that carries no usage says so with a null.
  .nullable()
  .optional();

/** A choice of the answer, as the OpenAI-compatible APIs write it. */
export const OpenAIChoiceSchema = z.object({
  // The message is what the answer carries: a choice without a message
  // is a malformed answer, and not an empty answer.
  message: OpenAIMessageSchema,
  finish_reason: z.string().nullable().optional(),
});

/** A choice of a fragment of the stream. */
export const OpenAIStreamChoiceSchema = z.object({
  // The delta is what the fragment carries: a choice without a delta
  // carries nothing that can be read.
  delta: OpenAIDeltaSchema,
  finish_reason: z.string().nullable().optional(),
});

/** The answer of the OpenAI-compatible APIs. */
export const OpenAIResponseSchema = z.object({
  choices: z.array(OpenAIChoiceSchema).optional(),
  usage: OpenAIUsageSchema,
});

/**
 * A fragment of the stream of the OpenAI-compatible APIs.
 *
 * The fragment has the shape of an answer, with the content in the `delta`
 * of the choice instead of the `message`. A fragment must carry a choice
 * or a usage: a fragment that carries neither is not a fragment of an
 * answer, and it is refused.
 */
export const OpenAIStreamChunkSchema = z
  .object({
    choices: z.array(OpenAIStreamChoiceSchema).optional(),
    usage: OpenAIUsageSchema,
  })
  .refine((chunk) => chunk.choices !== undefined || chunk.usage !== undefined, {
    message: 'the fragment carries neither a choice nor a usage',
  });
