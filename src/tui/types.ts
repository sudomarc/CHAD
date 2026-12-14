/**
 * Shared TUI types.
 *
 * The terminal UI is split into a pure state layer (`runtime-state.ts`,
 * `permission-broker.ts`, `commands.ts`) and thin Ink components, so the
 * behaviour can be unit tested without a terminal.
 */

import type { ToolDiff } from '../domain/contracts.js';
import type { PermissionRequest } from '../runtime/loop.js';

// ============================================================================
// Transcript
// ============================================================================

export type TranscriptEntry =
  | { readonly kind: 'user'; readonly id: string; readonly content: string }
  | {
      readonly kind: 'assistant';
      readonly id: string;
      readonly content: string;
      readonly streaming: boolean;
    }
  | { readonly kind: 'system'; readonly id: string; readonly content: string }
  | { readonly kind: 'error'; readonly id: string; readonly content: string }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly toolCallId: string;
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly status: 'pending' | 'ok' | 'error' | 'denied';
      readonly output?: string;
      readonly error?: string;
      readonly durationMs?: number;
      /** The change the tool made to a file, when it made one. */
      readonly diff?: ToolDiff;
    };

// ============================================================================
// Runtime Status
// ============================================================================

export type Activity = 'idle' | 'thinking' | 'tool' | 'streaming';

export interface BudgetCounter {
  readonly used: number;
  readonly total: number;
}

export interface BudgetState {
  readonly iterations: BudgetCounter;
  readonly requests: BudgetCounter;
  readonly toolCalls: BudgetCounter;
}

export interface RuntimeStateSnapshot {
  readonly entries: readonly TranscriptEntry[];
  readonly activity: Activity;
  readonly budget: BudgetState;
  readonly running: boolean;
  readonly provider: string;
  readonly model?: string;
  readonly notice?: string;
}

// ============================================================================
// Permissions
// ============================================================================

export type { PermissionRequest, PermissionResolution } from '../runtime/loop.js';

export interface PermissionPromptState {
  readonly request: PermissionRequest;
}
