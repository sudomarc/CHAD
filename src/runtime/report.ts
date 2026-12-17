/**
 * The ledger of a run: what happened, and what was not verified.
 *
 * The report of a run is the last thing the user reads. It must say what
 * happened, and nothing else: a file that was not changed, a check that
 * did not run, must not be in it.
 *
 * The ledger keeps the facts of the run — the files that the tools
 * changed, the commands they ran, the calls that failed — and the report
 * is built from them.
 */

import { resolve } from 'node:path';
import type { ToolResult } from '../domain/contracts.js';

/** The name of the tool that reads a file. */
const READ_TOOL = 'read';

/**
 * The claims that say that a check ran.
 *
 * The report cannot know what the model did outside of the tools: when
 * the answer says that a check ran, and no check ran in the run, the
 * claim is not verified. The patterns are deliberately narrow: a report
 * that doubts too much is a report that is not read.
 */
const CHECK_CLAIMS: readonly RegExp[] = [
  // The verb needs a check as its object: "I ran into an error" is not
  // a claim that a check ran.
  /\bI (?:just |already )?(?:ran|executed|verified) (?:the |a |an |all |my )?(?:tests?|checks?|lint|typecheck|type-check|build|command)\b/i,
  /(?<!\bno )\btests? (?:pass|passed|passing)\b/i,
  /(?<!\bno )\b(?:lint|typecheck|type-check|build|checks?) (?:pass|passed|passes|succeeded)\b/i,
];

/** Whether a text claims that a check ran. */
export function claimsACheck(text: string): boolean {
  return CHECK_CLAIMS.some((pattern) => pattern.test(text));
}

/**
 * What a run did, and what it did not verify.
 *
 * The ledger is fed with the calls of the tools and with their results.
 * It answers two questions: what changed, and what was not verified.
 */
export class RunLedger {
  constructor(private readonly workspaceRoot: string = process.cwd()) {}

  /** The files that were changed, with the order of the change. */
  private readonly changes = new Map<string, number>();
  /** The files that were read, with the order of the read. */
  private readonly reads = new Map<string, number>();
  /** The commands that ran, with their outcome. */
  private readonly checks: string[] = [];
  /** The calls that failed, with their reason. */
  private readonly failures: string[] = [];

  /** The order of the events of the run. */
  private order = 0;

  /** The identity of a file: one path, whatever spelling named it. */
  private identity(path: string): string {
    return resolve(this.workspaceRoot, path);
  }

  /** Note the result of a tool. */
  noteResult(name: string, result: ToolResult, args?: Readonly<Record<string, unknown>>): void {
    this.order++;

    if (result.diff) {
      this.changes.set(this.identity(result.diff.path), this.order);
    }

    // A read verifies a change only when it succeeded: a refused or
    // failed read never saw the file.
    if (name === READ_TOOL && !result.error && args) {
      const path = args.path;
      if (typeof path === 'string' && path.length > 0) {
        this.reads.set(this.identity(path), this.order);
      }
    }

    if (result.command) {
      this.checks.push(
        result.error ? `${result.command} — failed: ${result.error}` : `${result.command} — passed`
      );
    }

    if (result.error) {
      this.failures.push(`the tool ${name} failed: ${result.error}`);
    }
  }

  /**
   * Note a call that was announced and never executed.
   *
   * A call that did not run did not fail: the user refused it, the
   * limits stopped it, or the answer was cut in the middle. The report
   * says what happened to it.
   */
  noteUnanswered(name: string, reason: string): void {
    this.order++;
    this.failures.push(`the call of the tool ${name} was not completed: ${reason}`);
  }

  /**
   * The files that the tools changed.
   *
   * The paths are absolute: the report is read by the user, and a path
   * that is relative to the workspace is ambiguous.
   */
  filesChanged(workspaceRoot: string): string[] {
    return [...this.changes.keys()].map((path) => resolve(workspaceRoot, path));
  }

  /** The commands that ran, with their outcome. */
  checksRun(): string[] {
    return [...this.checks];
  }

  /**
   * The things that were not verified in this run.
   *
   * - a tool that failed: the run does not know what it would have done;
   * - a file that was changed and not read back: the content of the file
   *   was not seen after the change;
   * - an answer that says that a check ran, when no check ran.
   */
  unverified(workspaceRoot: string, finalAnswer?: string): string[] {
    const notes: string[] = [...this.failures];

    for (const path of this.changes.keys()) {
      const changedAt = this.changes.get(path) ?? 0;
      const readAt = this.reads.get(path);
      if (readAt !== undefined && readAt > changedAt) continue;
      notes.push(`the file ${resolve(workspaceRoot, path)} was changed and was not read back`);
    }

    if (finalAnswer !== undefined && this.checks.length === 0 && claimsACheck(finalAnswer)) {
      notes.push('the answer says that a check ran, but no check ran in this run');
    }

    return notes;
  }
}
