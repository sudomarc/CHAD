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

import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';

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
  | 'outside-the-workspace'
  | 'budget-exhausted';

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
  /** The directory the instructions were resolved from. */
  readonly workspaceRoot: string;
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

/** Read one instruction file, or say why it was not read. */
async function readInstructionFile(
  directory: string,
  name: InstructionFileName,
  budget: { remaining: number }
): Promise<{ file?: InstructionFile; skipped?: SkippedInstruction }> {
  const path = resolve(directory, name);

  let size: number;
  try {
    const stats = await stat(path);
    if (!stats.isFile()) {
      return { skipped: { path, name, reason: 'unreadable', detail: 'not a file' } };
    }
    size = stats.size;
  } catch {
    // The file is not there: it is not an error, it is simply nothing.
    return { skipped: { path, name, reason: 'missing' } };
  }

  if (size > MAX_INSTRUCTION_BYTES) {
    return {
      skipped: {
        path,
        name,
        reason: 'oversized',
        detail: `${size} bytes, the limit is ${MAX_INSTRUCTION_BYTES}`,
      },
    };
  }

  if (size > budget.remaining) {
    return {
      skipped: {
        path,
        name,
        reason: 'budget-exhausted',
        detail: `${size} bytes, ${budget.remaining} bytes are left`,
      },
    };
  }

  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (error) {
    return {
      skipped: {
        path,
        name,
        reason: 'unreadable',
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }

  budget.remaining -= size;

  return {
    file: {
      path,
      name,
      scope: directory,
      text,
      bytes: size,
      precedence: 0,
    },
  };
}

/**
 * The instruction files of one directory.
 *
 * The files that are refused are reported, and not hidden: the user must
 * know that an instruction file was not applied.
 */
export async function loadInstructionFiles(
  directory: string,
  budget: { remaining: number } = { remaining: MAX_TOTAL_INSTRUCTION_BYTES }
): Promise<{ files: InstructionFile[]; skipped: SkippedInstruction[] }> {
  const files: InstructionFile[] = [];
  const skipped: SkippedInstruction[] = [];

  for (const name of INSTRUCTION_FILES) {
    const result = await readInstructionFile(directory, name, budget);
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
  targetPath: string = workspaceRoot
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
    if (relativeTarget && !relativeTarget.startsWith('..')) {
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
    const loaded = await loadInstructionFiles(directory, budget);
    for (const file of loaded.files) {
      files.push({ ...file, precedence: precedence++ });
    }
    skipped.push(...loaded.skipped);
  }

  return { workspaceRoot: root, targetPath: target, files, skipped };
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
 */
export async function resolveInstructions(workspaceRoot: string): Promise<InstructionSet> {
  const target = resolve(workspaceRoot);
  const repository = (await findRepositoryRoot(target)) ?? target;
  return findApplicableInstructions(repository, target);
}
