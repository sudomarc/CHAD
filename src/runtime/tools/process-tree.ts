/**
 * The tree of the processes of a command.
 *
 * A command can start other processes: a build starts a compiler, a test
 * runner starts a worker. When the command is stopped — a timeout, a
 * cancellation — the processes it started must stop too, or they keep
 * running without a parent, with the files of the workspace open.
 *
 * The tree is read from `/proc`, on Linux. The processes are the children
 * of the command: they are killed before the command itself, so that a
 * child cannot start another one while it is being killed.
 */

import { readFileSync, readdirSync } from 'node:fs';

/**
 * The parent of a process, read from `/proc`.
 *
 * The second field of `/proc/<pid>/stat` holds the command, and it can
 * hold spaces and parentheses: the fields are read after the last
 * parenthesis.
 */
function readParent(pid: number): number | null {
  try {
    // The read is synchronous on purpose: the tree must be known before
    // the signals are sent.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const fields = stat.slice(close + 2).split(' ');
    const ppid = Number.parseInt(fields[1] ?? '', 10);
    return Number.isNaN(ppid) ? null : ppid;
  } catch {
    // The process is gone, or `/proc` is not there.
    return null;
  }
}

/**
 * The processes of the system, and their parents.
 *
 * The map is built from the parents: every process is found by reading
 * the entry of every process of `/proc`.
 */
function processParents(): Map<number, number> {
  const parents = new Map<number, number>();

  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    // `/proc` is not there: the tree cannot be read.
    return parents;
  }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    const ppid = readParent(pid);
    if (ppid !== null) parents.set(pid, ppid);
  }

  return parents;
}

/**
 * The descendants of a process, the deepest first.
 *
 * The order matters: a child is killed before its parent, so that it
 * cannot start another process while it is being killed.
 */
export function descendantsOf(pid: number): number[] {
  const parents = processParents();

  const children = new Map<number, number[]>();
  for (const [child, parent] of parents) {
    const list = children.get(parent);
    if (list) {
      list.push(child);
    } else {
      children.set(parent, [child]);
    }
  }

  const descendants: number[] = [];
  const depth = new Map<number, number>([[pid, 0]]);
  const queue = [pid];

  while (queue.length > 0) {
    const current = queue.shift() as number;
    const currentDepth = depth.get(current) ?? 0;
    for (const child of children.get(current) ?? []) {
      if (depth.has(child)) continue;
      depth.set(child, currentDepth + 1);
      descendants.push(child);
      queue.push(child);
    }
  }

  // The deepest first: the children are killed before their parent.
  return descendants.sort((a, b) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0));
}

/**
 * Kill a process and the processes it started.
 *
 * The signal is sent to every descendant, and then to the process. The
 * failures are ignored: a process that is already gone is not an error.
 *
 * The tree is read from `/proc`, and it is empty on the platforms that do
 * not have it: the process itself is killed there, and the limitation is
 * documented.
 */
export function killProcessTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;

  for (const descendant of descendantsOf(pid)) {
    try {
      process.kill(descendant, signal);
    } catch {
      // The process is already gone.
    }
  }

  try {
    process.kill(pid, signal);
  } catch {
    // The process is already gone.
  }
}
