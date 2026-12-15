/**
 * Repository discovery and instruction-file loading.
 *
 * The workspace of a run is the repository that holds the files the task
 * is about. The discovery walks the directories from the target up to the
 * filesystem root, and keeps the ones that hold a marker of a repository
 * or of a project.
 *
 * The instructions of a repository — `AGENTS.md`, `CLAUDE.md` — are read
 * from every directory between the workspace root and the target: the
 * instructions of a nested project apply to the files of that project,
 * and the instructions of the root apply to everything.
 */

import { existsSync, constants as fsConstants } from 'node:fs';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { open, realpath, stat } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { checkOpenFile } from '../../security/paths.js';
import { isSecretPath } from '../../security/secrets.js';

// ============================================================================
// Markers
// ============================================================================

/** The markers of a version control system. */
const VCS_MARKERS = ['.git', '.hg', '.svn'] as const;

/** The markers of a project. */
const PROJECT_MARKERS = [
  'chad.toml',
  'package.json',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'Gemfile',
  'composer.json',
] as const;

const ALL_MARKERS: readonly string[] = [...VCS_MARKERS, ...PROJECT_MARKERS];

/**
 * The files that hold the instructions of a directory.
 *
 * `chad.toml` is not one of them: it holds the configuration of CHAD, and
 * it is read by the configuration, not by the model.
 */
export const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

export type InstructionFileName = (typeof INSTRUCTION_FILES)[number];

/**
 * The largest instruction file that is read.
 *
 * The instructions are project data: they go into the prompt of the model,
 * and a file that is too large is refused instead of being loaded.
 */
export const MAX_INSTRUCTION_BYTES = 64 * 1024;

/**
 * The largest total of the instructions that are loaded.
 *
 * The prompt of the model has a size: the instructions of a repository
 * cannot fill it.
 */
export const MAX_TOTAL_INSTRUCTION_BYTES = 256 * 1024;

// ============================================================================
// Types
// ============================================================================

/** An instruction file that was read. */
export interface InstructionFile {
  /** The absolute path of the file. */
  readonly path: string;
  /** The name of the file. */
  readonly name: InstructionFileName;
  /** The directory the file applies to. */
  readonly scope: string;
  /** The text of the file. */
  readonly text: string;
  /** The size of the text, in bytes. */
  readonly bytes: number;
  /** The order of the application: the lower, the earlier. */
  readonly precedence: number;
}

/** Why an instruction file was not loaded. */
export type InstructionSkipReason =
  | 'missing'
  | 'unreadable'
  | 'oversized'
  | 'secret'
  | 'outside-the-workspace'
  | 'budget-exhausted'
  | 'unverifiable';

/** The ways the discovery reads the files. */
export interface DiscoveryOptions {
  /**
   * The way the path of an open file is found: it is the way the system
   * knows the file that is open. The tests replace it to simulate a
   * system that cannot tell.
   */
  readonly pathOf?: (handle: FileHandle) => Promise<string | null>;
}

/** An instruction file that was not loaded, and why. */
export interface SkippedInstruction {
  readonly path: string;
  readonly name: InstructionFileName;
  readonly reason: InstructionSkipReason;
  /** The detail of the reason, when there is one. */
  readonly detail?: string;
}

/** The instructions that apply to a target, and the ones that were refused. */
export interface InstructionSet {
  /**
   * The root of the scope: the directory the instructions were resolved
   * from. It is the root of the repository, and not necessarily the
   * workspace of the run.
   */
  readonly scopeRoot: string;
  /** The path the instructions were resolved for. */
  readonly targetPath: string;
  /** The instructions that were read, in the order of their application. */
  readonly files: readonly InstructionFile[];
  /** The instruction files that were not read, and why. */
  readonly skipped: readonly SkippedInstruction[];
}

/** The root of a workspace, and what holds it. */
export interface WorkspaceRoot {
  readonly path: string;
  readonly markers: readonly string[];
  readonly instructionFiles: readonly InstructionFile[];
}

// ============================================================================
// Discovery
// ============================================================================

/** Whether a directory holds a marker of a repository or of a project. */
function hasMarker(directory: string): boolean {
  for (const marker of ALL_MARKERS) {
    try {
      if (existsSync(resolve(directory, marker))) return true;
    } catch {
      // A directory that cannot be read holds no marker.
    }
  }
  return false;
}

/**
 * The directories that hold a marker, from the start up to the filesystem
 * root.
 *
 * The nearest one comes first: it is the root of the workspace.
 */
export async function discoverRoots(start: string): Promise<string[]> {
  const roots: string[] = [];
  let directory = resolve(start);
  const seen = new Set<string>();

  while (true) {
    const canonical = resolve(directory);
    if (seen.has(canonical)) break;
    seen.add(canonical);

    if (hasMarker(canonical)) {
      roots.push(canonical);
    }

    const parent = dirname(canonical);
    if (parent === canonical) break; // Reached the filesystem root
    directory = parent;
  }

  return roots;
}

/**
 * The root of the workspace of a path.
 *
 * The nearest directory that holds a marker is the root: the repository
 * of the file, or the project that holds it.
 */
export async function findWorkspaceRoot(start?: string): Promise<string | null> {
  const roots = await discoverRoots(start ?? process.cwd());
  return roots[0] ?? null;
}

/**
 * The root of the repository of a path.
 *
 * The repository is the directory that holds the version control system:
 * the instructions of the repository apply to the projects it holds. When
 * there is no version control system, the nearest project is the root.
 */
export async function findRepositoryRoot(start?: string): Promise<string | null> {
  let directory = resolve(start ?? process.cwd());
  const seen = new Set<string>();
  let project: string | null = null;

  while (true) {
    const canonical = resolve(directory);
    if (seen.has(canonical)) break;
    seen.add(canonical);

    for (const marker of VCS_MARKERS) {
      if (existsSync(resolve(canonical, marker))) {
        return canonical;
      }
    }

    if (!project && PROJECT_MARKERS.some((marker) => existsSync(resolve(canonical, marker)))) {
      project = canonical;
    }

    const parent = dirname(canonical);
    if (parent === canonical) break; // Reached the filesystem root
    directory = parent;
  }

  return project;
}

/** The markers that a directory holds. */
export function markersOf(directory: string): readonly string[] {
  const markers: string[] = [];
  for (const marker of ALL_MARKERS) {
    try {
      if (existsSync(resolve(directory, marker))) {
        markers.push(marker);
      }
    } catch {
      // A directory that cannot be read holds no marker.
    }
  }
  return markers;
}

// ============================================================================
// Instruction files
// ============================================================================

/**
 * The flags of the reading of an instruction file.
 *
 * `O_NOFOLLOW` refuses a link that appeared at the last moment: the file
 * that was validated is the file that is read. `O_NONBLOCK` keeps the
 * reading from waiting on a device that never answers.
 */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;

/** The code of an error of the file system. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** Whether an error means that the file is not there. */
function isMissingError(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

/** The detail of an error, for the report of a refusal. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The canonical path of a directory.
 *
 * The workspace can be chosen through a link: the files of the workspace
 * are then compared with the physical path, and the root of the scope
 * must be physical too, or every file of the workspace looks like it is
 * outside of it.
 */
async function canonicalRoot(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    // The directory does not exist, or cannot be read: the path itself is
    // the root, and the files that are found will be refused.
    return resolve(path);
  }
}

/**
 * Read one instruction file, or say why it was not read.
 *
 * The file is read through its canonical target: a link that points outside
 * the scope, or to a file that holds a secret, is refused before anything
 * is read. The read is bounded, and the size that is charged to the budget
 * is the size that was really read: a file that grows between the check and
 * the read cannot cross the limit.
 */
async function readInstructionFile(
  directory: string,
  name: InstructionFileName,
  budget: { remaining: number },
  scopeRoot: string,
  options: DiscoveryOptions = {}
): Promise<{ file?: InstructionFile; skipped?: SkippedInstruction }> {
  const path = resolve(directory, name);

  // The target of the file is resolved first: a link that points outside
  // the scope must never be followed, and the file that holds a secret
  // must never reach the model.
  let canonical: string;
  try {
    canonical = await realpath(path);
  } catch (error) {
    if (isMissingError(error)) {
      // The file is not there: it is not an error, it is simply nothing.
      return { skipped: { path, name, reason: 'missing' } };
    }
    return {
      skipped: { path, name, reason: 'unreadable', detail: describeError(error) },
    };
  }

  if (!isWithin(scopeRoot, canonical)) {
    return {
      skipped: {
        path,
        name,
        reason: 'outside-the-workspace',
        detail: `the file points to ${canonical}, outside ${scopeRoot}`,
      },
    };
  }

  if (isSecretPath(canonical)) {
    return {
      skipped: { path, name, reason: 'secret', detail: 'the file holds a secret' },
    };
  }

  // The identity of the file that is validated. A file that is replaced
  // between this measure and the opening has another identity, and the
  // read is refused.
  let validated: Stats;
  try {
    validated = await stat(canonical);
  } catch (error) {
    if (isMissingError(error)) {
      return { skipped: { path, name, reason: 'missing' } };
    }
    return {
      skipped: { path, name, reason: 'unreadable', detail: describeError(error) },
    };
  }

  let handle: FileHandle;
  try {
    handle = await open(canonical, READ_FLAGS);
  } catch (error) {
    if (isMissingError(error)) {
      return { skipped: { path, name, reason: 'missing' } };
    }
    return {
      skipped: { path, name, reason: 'unreadable', detail: describeError(error) },
    };
  }

  try {
    // The file that is open must be the file that was validated: a
    // directory of the path can be replaced by a link between the
    // validation and the opening, and the read would then leave the
    // workspace.
    //
    // When the system cannot tell which file is open, the check refuses:
    // the containment of the file cannot be proven, and a read that
    // cannot be proven stays inside is not done.
    const verdict = await checkOpenFile(handle, canonical, validated, options.pathOf);
    if (!verdict.ok) {
      return {
        skipped: {
          path,
          name,
          reason: verdict.reason === 'unverifiable' ? 'unverifiable' : 'unreadable',
          detail: verdict.detail,
        },
      };
    }

    // The size is taken from the file that is open, and not from the path:
    // the file that is read is the one that is measured.
    const opened = await handle.stat();
    if (!opened.isFile()) {
      return {
        skipped: { path, name, reason: 'unreadable', detail: 'not a regular file' },
      };
    }

    if (opened.size > MAX_INSTRUCTION_BYTES) {
      return {
        skipped: {
          path,
          name,
          reason: 'oversized',
          detail: `${opened.size} bytes, the limit is ${MAX_INSTRUCTION_BYTES}`,
        },
      };
    }

    if (opened.size > budget.remaining) {
      return {
        skipped: {
          path,
          name,
          reason: 'budget-exhausted',
          detail: `${opened.size} bytes, ${budget.remaining} bytes are left`,
        },
      };
    }

    // The reading goes until the end of the file, or until the limit is
    // crossed: a single read can return less than what the file holds,
    // and the instructions would be cut in the middle without a refusal.
    const buffer = Buffer.alloc(MAX_INSTRUCTION_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, null);
      if (chunk.bytesRead === 0) break;
      bytesRead += chunk.bytesRead;
    }

    if (bytesRead > MAX_INSTRUCTION_BYTES) {
      return {
        skipped: {
          path,
          name,
          reason: 'oversized',
          detail: `the file grew to ${bytesRead} bytes, the limit is ${MAX_INSTRUCTION_BYTES}`,
        },
      };
    }

    // The budget is charged with the number of bytes that were really
    // read: a file that grew cannot make the budget go below zero.
    if (bytesRead > budget.remaining) {
      return {
        skipped: {
          path,
          name,
          reason: 'budget-exhausted',
          detail: `the file grew to ${bytesRead} bytes, ${budget.remaining} bytes are left`,
        },
      };
    }

    budget.remaining -= bytesRead;
    const text = buffer.subarray(0, bytesRead).toString('utf-8');

    return {
      file: {
        path,
        name,
        scope: directory,
        text,
        bytes: bytesRead,
        precedence: 0,
      },
    };
  } catch (error) {
    return {
      skipped: { path, name, reason: 'unreadable', detail: describeError(error) },
    };
  } finally {
    // The failure of the close must not replace the result of the read:
    // the file was read, and the outcome is a file or a refusal.
    await handle.close().catch(() => {
      // The descriptor is closed anyway, or the process will.
    });
  }
}

/**
 * The instruction files of one directory.
 *
 * The files that are refused are reported, and not hidden: the user must
 * know that an instruction file was not applied.
 *
 * The `scopeRoot` is the directory the files must stay in: a file that
 * points outside of it is refused. The root is resolved through its
 * links, because the files are compared with their canonical path.
 */
export async function loadInstructionFiles(
  directory: string,
  budget: { remaining: number } = { remaining: MAX_TOTAL_INSTRUCTION_BYTES },
  scopeRoot: string = directory,
  options: DiscoveryOptions = {}
): Promise<{ files: InstructionFile[]; skipped: SkippedInstruction[] }> {
  const files: InstructionFile[] = [];
  const skipped: SkippedInstruction[] = [];
  const scope = await canonicalRoot(scopeRoot);

  for (const name of INSTRUCTION_FILES) {
    const result = await readInstructionFile(directory, name, budget, scope, options);
    if (result.file) {
      files.push(result.file);
    } else if (result.skipped) {
      skipped.push(result.skipped);
    }
  }

  return { files, skipped };
}

/**
 * Whether a path is inside a directory.
 *
 * The comparison is made on the resolved paths: `..` cannot be used to
 * leave the workspace.
 */
export function isWithin(root: string, path: string): boolean {
  const from = resolve(root);
  const to = resolve(path);
  if (from === to) return true;
  return to.startsWith(from.endsWith(sep) ? from : `${from}${sep}`);
}

/**
 * The instructions that apply to a path.
 *
 * The directories between the workspace root and the target are walked,
 * from the root to the target: the instructions of the root apply to
 * everything, and the instructions of the nearest directory apply to the
 * files of that directory. The most specific instructions are applied
 * last, and they win over the most general ones.
 *
 * A target that is outside the workspace gets the instructions of the
 * workspace root only: a path cannot reach the files that are above it.
 */
export async function findApplicableInstructions(
  workspaceRoot: string,
  targetPath: string = workspaceRoot,
  options: DiscoveryOptions = {}
): Promise<InstructionSet> {
  const root = resolve(workspaceRoot);
  const target = resolve(targetPath);
  const budget = { remaining: MAX_TOTAL_INSTRUCTION_BYTES };

  const files: InstructionFile[] = [];
  const skipped: SkippedInstruction[] = [];

  // The directories of the target, from the workspace root down to it.
  const directories: string[] = [];
  if (isWithin(root, target)) {
    const relativeTarget = relative(root, target);
    let current = root;
    directories.push(current);
    // Only a real traversal of a parent is refused. A directory whose name
    // starts with two dots — `..cache` — is a directory of the workspace.
    const escapes = relativeTarget === '..' || relativeTarget.startsWith(`..${sep}`);
    if (relativeTarget && !escapes) {
      for (const part of relativeTarget.split(sep)) {
        if (!part) continue;
        current = resolve(current, part);
        directories.push(current);
      }
    }
  } else {
    directories.push(root);
    skipped.push({
      path: target,
      name: INSTRUCTION_FILES[0],
      reason: 'outside-the-workspace',
      detail: `the target is outside ${root}`,
    });
  }

  let precedence = 0;
  for (const directory of directories) {
    const loaded = await loadInstructionFiles(directory, budget, root, options);
    for (const file of loaded.files) {
      files.push({ ...file, precedence: precedence++ });
    }
    skipped.push(...loaded.skipped);
  }

  return { scopeRoot: root, targetPath: target, files, skipped };
}

/**
 * The root of the workspace and the instructions that apply to it.
 */
export async function getWorkspaceInfo(start?: string): Promise<WorkspaceRoot | null> {
  const root = await findWorkspaceRoot(start);
  if (!root) return null;

  const loaded = await loadInstructionFiles(root);
  return {
    path: root,
    markers: markersOf(root),
    instructionFiles: loaded.files,
  };
}

/**
 * The instructions that apply to a workspace.
 *
 * The scope starts at the root of the repository — the directory that
 * holds the version control system — and ends at the workspace: the
 * instructions of the repository apply to the projects it holds, and the
 * instructions of the workspace are the most specific ones.
 *
 * The workspace is resolved through its links before the walk: the
 * ancestors of a directory that is chosen through a link are the ones of
 * the link, and not the ones of the directory it names. The label of the
 * prompt is not built here: it names the directory the tools are bound
 * to.
 */
export async function resolveInstructions(
  workspaceRoot: string,
  options: DiscoveryOptions = {}
): Promise<InstructionSet> {
  const target = await canonicalRoot(resolve(workspaceRoot));
  const repository = (await findRepositoryRoot(target)) ?? target;
  return findApplicableInstructions(repository, target, options);
}
