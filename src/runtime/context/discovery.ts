/**
 * Repository discovery and instruction-file loading.
 */

import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

// ============================================================================
// Markers
// ============================================================================

const VCS_MARKERS = ['.git', '.hg', '.svn'];
const PROJECT_MARKERS = [
  'chad.toml',
  'AGENTS.md',
  'CLAUDE.md',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'package.json',
];
const ALL_MARKERS = [...VCS_MARKERS, ...PROJECT_MARKERS];

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'chad.toml'] as const;
export type InstructionFileName = (typeof INSTRUCTION_FILES)[number];

// ============================================================================
// Types
// ============================================================================

export interface InstructionFile {
  readonly path: string;
  readonly name: InstructionFileName;
  readonly text: string;
  readonly precedence: number; // lower = higher priority
}

export interface WorkspaceRoot {
  readonly path: string;
  readonly markers: readonly string[];
  readonly instructionFiles: readonly InstructionFile[];
}

// ============================================================================
// Discovery Functions
// ============================================================================

function hasMarker(directory: string): boolean {
  try {
    for (const marker of ALL_MARKERS) {
      if (existsSync(resolve(directory, marker))) return true;
    }
  } catch {
    // Ignore
  }
  return false;
}

import { existsSync } from 'node:fs';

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
    if (parent === canonical) break; // Reached filesystem root
    directory = parent;
  }

  return roots;
}

export async function findWorkspaceRoot(start?: string): Promise<string | null> {
  const roots = await discoverRoots(start ?? process.cwd());
  return roots[0] ?? null;
}

// ============================================================================
// Instruction Loading
// ============================================================================

export async function loadInstructionFiles(root: string): Promise<readonly InstructionFile[]> {
  const directory = resolve(root);
  const instructions: InstructionFile[] = [];

  for (let i = 0; i < INSTRUCTION_FILES.length; i++) {
    const name = INSTRUCTION_FILES[i]!; // Non-null assertion: i < INSTRUCTION_FILES.length
    const path = resolve(directory, name);
    try {
      const stats = await stat(path);
      if (stats.isFile()) {
        const text = await readFile(path, 'utf-8');
        instructions.push({ path, name, text, precedence: i });
      }
    } catch {
      // File doesn't exist, skip
    }
  }

  instructions.sort((a, b) => a.precedence - b.precedence);
  return instructions;
}

export async function getWorkspaceInfo(start?: string): Promise<WorkspaceRoot | null> {
  const root = await findWorkspaceRoot(start);
  if (!root) return null;

  const markers: string[] = [];
  for (const marker of ALL_MARKERS) {
    if (existsSync(resolve(root, marker))) {
      markers.push(marker);
    }
  }

  const instructionFiles = await loadInstructionFiles(root);

  return { path: root, markers, instructionFiles };
}

// ============================================================================
// System Prompt Building
// ============================================================================

export function buildSystemPrompt(
  task: string,
  instructions: readonly InstructionFile[],
  workspaceRoot: string
): string {
  let prompt = `You are CHAD, a local-first coding agent. Solve the user's task using the available tools, then state your final answer.\nTask: ${task}`;

  if (instructions.length > 0) {
    prompt += '\n\n--- Repository Instructions ---\n';
    for (const inst of instructions) {
      prompt += `\n### ${inst.name} (${inst.path})\n${inst.text}\n`;
    }
    prompt += '--- End Instructions ---\n';
  }

  prompt += `\nWorkspace root: ${workspaceRoot}`;

  return prompt;
}
