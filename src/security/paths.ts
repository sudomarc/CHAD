/**
 * The paths of the files that are open.
 *
 * A path is validated before a file is read: the target is resolved, and
 * the file must stay inside the workspace. Between the validation and the
 * opening, the path can be changed — a parent directory can be replaced
 * by a link — and the file that is opened can then be another one.
 *
 * The checks of this module close that window: the identity of the file
 * that is open, and the path the system knows for it.
 */

import type { FileHandle } from 'node:fs/promises';
import { readlink } from 'node:fs/promises';

/**
 * The path of the file that is open, when the system can tell it.
 *
 * Linux exposes the path of an open file in `/proc`. The path is the one
 * the kernel knows: it is not affected by a later replacement of the
 * directories of the path.
 *
 * `null` is returned when the system cannot tell — `/proc` is not
 * mounted, or the platform does not have it.
 */
export async function pathOfOpenFile(handle: FileHandle): Promise<string | null> {
  try {
    return await readlink(`/proc/self/fd/${handle.fd}`);
  } catch {
    // The system cannot tell: the other checks carry the proof.
    return null;
  }
}

/**
 * Whether the file that is open is the file of the path.
 *
 * The identity of the file — the device and the inode — is compared with
 * the one of the file that was validated. A file that was replaced
 * between the validation and the opening has another identity.
 *
 * When the system can tell the path of the open file, the path is
 * compared too: a parent directory that was replaced by a link sends the
 * read to another file, and the path of that file says so.
 */
export async function isOpenFileAt(
  handle: FileHandle,
  canonical: string,
  identity: { readonly dev: number; readonly ino: number }
): Promise<boolean> {
  const opened = await handle.stat();
  if (opened.dev !== identity.dev || opened.ino !== identity.ino) {
    return false;
  }

  const actual = await pathOfOpenFile(handle);
  if (actual === null) return true;

  // A file that was deleted while it was open keeps a path that names
  // it with a marker: it is not the file that was validated.
  return actual === canonical;
}
