/**
 * Permission broker: bridges the synchronous agent loop with the interactive
 * terminal prompt.
 *
 * The agent loop asks for a decision with `request()`, the TUI renders the
 * prompt and calls `resolve()`. If the prompt is dismissed without a
 * decision, the request is denied (fail closed).
 */

import type { PermissionRequest, PermissionResolution } from '../runtime/loop.js';

interface PendingPermission {
  readonly request: PermissionRequest;
  readonly resolve: (resolution: PermissionResolution) => void;
}

export class PermissionBroker {
  private pending?: PendingPermission;

  /** The request currently waiting for a decision, if any. */
  get pendingRequest(): PermissionRequest | undefined {
    return this.pending?.request;
  }

  get hasPending(): boolean {
    return this.pending !== undefined;
  }

  /**
   * Register a permission request and wait for the user's decision.
   * A second concurrent request denies the first one (fail closed).
   */
  request(request: PermissionRequest): Promise<PermissionResolution> {
    if (this.pending) {
      const previous = this.pending;
      this.pending = undefined;
      previous.resolve('deny');
    }

    return new Promise<PermissionResolution>((resolve) => {
      this.pending = { request, resolve };
    });
  }

  /** Resolve the pending request. Returns false when nothing was pending. */
  resolve(resolution: PermissionResolution): boolean {
    const pending = this.pending;
    if (!pending) {
      return false;
    }

    this.pending = undefined;
    pending.resolve(resolution);
    return true;
  }

  /** Deny and clear any pending request (used when the session is torn down). */
  cancel(): void {
    this.resolve('deny');
  }
}
