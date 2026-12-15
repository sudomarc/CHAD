/**
 * The shape of the answers of the OpenAI-compatible APIs.
 *
 * The shape belongs to the provider, and not to the domain: it lives in
 * the adapter, and it is parsed before it becomes the contract of the
 * domain. The answer of a provider that does not match this shape is
 * refused, and not read field by field.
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

/** A choice of the answer, as the OpenAI-compatible APIs write it. */
export const OpenAIChoiceSchema = z.object({
  message: z
    .object({
      content: z.string().nullable().optional(),
      tool_calls: z.array(OpenAIToolCallSchema).optional(),
    })
    .optional(),
  delta: z
    .object({
      content: z.string().nullable().optional(),
      tool_calls: z.array(OpenAIStreamToolCallSchema).optional(),
    })
    .optional(),
  finish_reason: z.string().nullable().optional(),
});

/** The answer of the OpenAI-compatible APIs. */
export const OpenAIResponseSchema = z.object({
  choices: z.array(OpenAIChoiceSchema).optional(),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .optional(),
});

/**
 * A fragment of the stream of the OpenAI-compatible APIs.
 *
 * The fragment has the shape of an answer, with the content in the `delta`
 * of the choice instead of the `message`.
 */
export const OpenAIStreamChunkSchema = OpenAIResponseSchema;
