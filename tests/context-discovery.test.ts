/**
 * The discovery of the workspace and of the instructions of a repository.
 */

import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_INSTRUCTION_BYTES,
  findApplicableInstructions,
  findRepositoryRoot,
  findWorkspaceRoot,
  isWithin,
  loadInstructionFiles,
  resolveInstructions,
} from '../src/runtime/context/discovery.js';
import { checkOpenFile, pathOfOpenFile } from '../src/security/paths.js';

let workspace = '';

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-context-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** Create a directory and a file in it. */
async function makeFile(path: string, text: string): Promise<void> {
  await mkdir(join(workspace, path, '..'), { recursive: true });
  await writeFile(join(workspace, path), text, 'utf-8');
}

describe('the discovery of the workspace', () => {
  it('finds the nearest directory that holds a marker', async () => {
    await mkdir(join(workspace, '.git'), { recursive: true });
    await makeFile('packages/app/package.json', '{}\n');
    await mkdir(join(workspace, 'packages/app/src'), { recursive: true });

    const root = await findWorkspaceRoot(join(workspace, 'packages/app/src'));

    // The nearest marker is the package of the application, not the
    // repository that holds it.
    expect(root).toBe(join(workspace, 'packages/app'));
  });

  it('finds the repository when there is no nearer project', async () => {
    await mkdir(join(workspace, '.git'), { recursive: true });
    await makeFile('src/main.ts', 'export const a = 1;\n');

    const root = await findWorkspaceRoot(join(workspace, 'src'));

    expect(root).toBe(workspace);
  });

  it('answers nothing when there is no marker', async () => {
    expect(await findWorkspaceRoot(workspace)).toBeNull();
  });

  it('finds the repository of a nested project', async () => {
    // The project holds a marker of its own, but the instructions of the
    // repository apply to it: the repository is the root of the scope.
    await mkdir(join(workspace, '.git'), { recursive: true });
    await makeFile('packages/app/package.json', '{}\n');

    const root = await findRepositoryRoot(join(workspace, 'packages/app'));

    expect(root).toBe(workspace);
    expect(await findWorkspaceRoot(join(workspace, 'packages/app'))).toBe(
      join(workspace, 'packages/app')
    );
  });

  it('falls back on the project when there is no version control system', async () => {
    await makeFile('packages/app/package.json', '{}\n');

    expect(await findRepositoryRoot(join(workspace, 'packages/app'))).toBe(
      join(workspace, 'packages/app')
    );
  });

  it('knows whether a path is inside a directory', () => {
    expect(isWithin(workspace, join(workspace, 'src', 'a.ts'))).toBe(true);
    expect(isWithin(workspace, workspace)).toBe(true);
    // `..` cannot be used to leave the workspace.
    expect(isWithin(workspace, join(workspace, '..', 'elsewhere'))).toBe(false);
    // A directory whose name starts like the workspace is not inside it.
    expect(isWithin(workspace, `${workspace}-other`)).toBe(false);
  });
});

describe('the instruction files', () => {
  it('reads the instructions of a directory', async () => {
    await makeFile('AGENTS.md', 'the rules of the repository\n');
    await makeFile('CLAUDE.md', 'the other rules\n');

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files.map((file) => file.name)).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(loaded.files[0]?.text).toBe('the rules of the repository\n');
    expect(loaded.files[0]?.scope).toBe(workspace);
  });

  it('does not read the configuration of CHAD as an instruction', async () => {
    await makeFile('chad.toml', 'provider = "openai"\n');

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toEqual([]);
  });

  it('says that a missing file is missing', async () => {
    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toEqual([]);
    expect(loaded.skipped.map((file) => file.reason)).toContain('missing');
  });

  it('refuses a file that cannot be read', async () => {
    // A directory cannot be read as a file: the refusal is reported, and
    // the file is not loaded.
    await mkdir(join(workspace, 'AGENTS.md'), { recursive: true });

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toEqual([]);
    expect(loaded.skipped[0]?.reason).toBe('unreadable');
  });

  it('refuses a file that is too large', async () => {
    await makeFile('AGENTS.md', 'x'.repeat(MAX_INSTRUCTION_BYTES + 1));

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toEqual([]);
    expect(loaded.skipped[0]?.reason).toBe('oversized');
  });

  it('refuses the files that do not fit the budget', async () => {
    // The budget is the total of the instructions that are loaded, and it
    // is shared by the directories of the scope.
    const chunk = Math.floor(MAX_INSTRUCTION_BYTES / 2);
    let path = '';
    for (let depth = 0; depth < 10; depth++) {
      path = path ? `${path}/level-${depth}` : 'level-0';
      await makeFile(`${path}/AGENTS.md`, 'x'.repeat(chunk));
    }

    const set = await findApplicableInstructions(workspace, join(workspace, path));

    const loaded = set.files.length;
    expect(loaded).toBeGreaterThan(0);
    expect(loaded).toBeLessThan(10);
    expect(set.skipped.some((file) => file.reason === 'budget-exhausted')).toBe(true);
  });
});

describe('the links of the instruction files', () => {
  it('refuses an instruction file that points outside the workspace', async () => {
    // The link is the attack: the file that is named `AGENTS.md` points to
    // a file that is not in the workspace, and its content would reach
    // the model.
    const outside = await mkdtemp(join(tmpdir(), 'chad-outside-'));
    try {
      await writeFile(join(outside, 'private.md'), 'the private content\n', 'utf-8');
      await symlink(join(outside, 'private.md'), join(workspace, 'AGENTS.md'));

      const loaded = await loadInstructionFiles(workspace);

      expect(loaded.files).toEqual([]);
      expect(loaded.skipped.some((file) => file.reason === 'outside-the-workspace')).toBe(true);
      // The content of the target is nowhere in the result.
      expect(JSON.stringify(loaded)).not.toContain('the private content');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses an instruction file that points to a secret', async () => {
    // The link stays inside the workspace, but it names a file that holds
    // a secret: the policy of the secrets applies to the target.
    await makeFile('.env', 'API_KEY=the-secret-value\n');
    await symlink(join(workspace, '.env'), join(workspace, 'AGENTS.md'));

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toEqual([]);
    expect(loaded.skipped.some((file) => file.reason === 'secret')).toBe(true);
    expect(JSON.stringify(loaded)).not.toContain('the-secret-value');
  });

  it('accepts an instruction file that points inside the workspace', async () => {
    await makeFile('docs/rules.md', 'the rules of the repository\n');
    await symlink(join(workspace, 'docs/rules.md'), join(workspace, 'AGENTS.md'));

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toHaveLength(1);
    expect(loaded.files[0]?.text).toBe('the rules of the repository\n');
  });

  it('accepts a workspace that is chosen through a link', async () => {
    // The user can choose the workspace through a link: the files of the
    // workspace are then compared with their physical path, and the root
    // of the scope must be physical too.
    const alias = join(workspace, 'alias');
    await mkdir(join(workspace, 'real'), { recursive: true });
    await writeFile(join(workspace, 'real', 'AGENTS.md'), 'the rules\n', 'utf-8');
    await symlink(join(workspace, 'real'), alias);

    const loaded = await loadInstructionFiles(alias);

    expect(loaded.files).toHaveLength(1);
    expect(loaded.files[0]?.text).toBe('the rules\n');
    expect(loaded.skipped.some((file) => file.reason === 'outside-the-workspace')).toBe(false);
  });

  it('finds the repository of a workspace that is chosen through a link', async () => {
    // The ancestors of a directory that is chosen through a link are the
    // ones of the link: the discovery must walk the physical directory,
    // or the instructions of the repository are missed.
    const alias = join(workspace, 'alias');
    await mkdir(join(workspace, '.git'), { recursive: true });
    await mkdir(join(workspace, 'real'), { recursive: true });
    await writeFile(join(workspace, 'AGENTS.md'), 'the rules of the repository\n', 'utf-8');
    await symlink(join(workspace, 'real'), alias);

    const set = await resolveInstructions(alias);

    // The instructions of the repository apply to the workspace that is
    // named through the link.
    expect(set.files.map((file) => file.path)).toEqual([join(workspace, 'AGENTS.md')]);
  });

  it('reports a file that cannot be reached as unreadable', async () => {
    // A root ignores the mode of a directory: the case cannot be built.
    if (typeof process.getuid === 'function' && process.getuid() === 0) return;

    const locked = join(workspace, 'locked');
    await mkdir(locked, { recursive: true });
    await chmod(locked, 0o000);

    try {
      const loaded = await loadInstructionFiles(locked);

      expect(loaded.files).toEqual([]);
      expect(loaded.skipped[0]?.reason).toBe('unreadable');
      expect(loaded.skipped[0]?.detail).toBeTruthy();
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it('reads a file that is exactly at the limit', async () => {
    await makeFile('AGENTS.md', 'x'.repeat(MAX_INSTRUCTION_BYTES));

    const loaded = await loadInstructionFiles(workspace);

    expect(loaded.files).toHaveLength(1);
    expect(loaded.files[0]?.bytes).toBe(MAX_INSTRUCTION_BYTES);
  });

  it('refuses a file that was replaced while it was read', async () => {
    // The parent of the file is replaced by a link between the
    // validation of the path and the opening of the file. The file that
    // is open is then another one, and the read is refused.
    const outside = await mkdtemp(join(tmpdir(), 'chad-swapped-'));
    try {
      await mkdir(join(workspace, 'docs'), { recursive: true });
      await writeFile(join(workspace, 'docs', 'AGENTS.md'), 'the rules\n', 'utf-8');
      await writeFile(join(outside, 'AGENTS.md'), 'the private content\n', 'utf-8');

      const canonical = await realpath(join(workspace, 'docs', 'AGENTS.md'));
      const identity = await stat(canonical);

      // The parent is replaced by a link to a directory outside the
      // workspace.
      await rm(join(workspace, 'docs'), { recursive: true });
      await symlink(outside, join(workspace, 'docs'));

      // The file that is opened now is the one outside the workspace.
      const handle = await open(canonical, 'r');
      try {
        const verdict = await checkOpenFile(handle, canonical, identity);
        expect(verdict.ok).toBe(false);

        // The path of the open file says where it really is.
        const actual = await pathOfOpenFile(handle);
        if (actual !== null) {
          // The path of the system can name the physical directory: the
          // temporary directory can be a link.
          expect(actual).toBe(await realpath(join(outside, 'AGENTS.md')));
          expect(actual).not.toBe(canonical);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a file whose parent was replaced before it was measured', async () => {
    // The parent is replaced between the resolution of the path and the
    // measure of the file: the measure and the opening then name the
    // same file outside the workspace, and the identity alone cannot
    // tell. The path of the file that is open is the proof.
    const outside = await mkdtemp(join(tmpdir(), 'chad-swapped-early-'));
    try {
      await mkdir(join(workspace, 'nested'), { recursive: true });
      await writeFile(join(workspace, 'nested', 'AGENTS.md'), 'the rules\n', 'utf-8');
      await writeFile(join(outside, 'AGENTS.md'), 'the private content\n', 'utf-8');

      const canonical = await realpath(join(workspace, 'nested', 'AGENTS.md'));

      // The parent is replaced before the file is measured.
      await rename(join(workspace, 'nested'), join(workspace, 'original'));
      await symlink(outside, join(workspace, 'nested'));

      const identity = await stat(canonical);
      const handle = await open(canonical, 'r');
      try {
        const verdict = await checkOpenFile(handle, canonical, identity);
        expect(verdict.ok).toBe(false);
      } finally {
        await handle.close();
      }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses a file when the system cannot tell which file is open', async () => {
    // The identity of the file is not a proof of its place: a parent can
    // be replaced before the file is measured. When the system cannot
    // tell the path of the file that is open, the containment cannot be
    // proven, and the read is refused.
    await makeFile('AGENTS.md', 'the rules\n');

    const loaded = await loadInstructionFiles(workspace, undefined, undefined, {
      pathOf: async () => null,
    });

    expect(loaded.files).toEqual([]);
    expect(loaded.skipped[0]?.reason).toBe('unverifiable');
    expect(loaded.skipped[0]?.detail).toBeTruthy();
  });

  it('sees the file that is really open', async () => {
    await makeFile('AGENTS.md', 'the rules\n');

    const canonical = await realpath(join(workspace, 'AGENTS.md'));
    const identity = await stat(canonical);
    const handle = await open(canonical, 'r');

    try {
      // The file that is open is the file of the path.
      const verdict = await checkOpenFile(handle, canonical, identity);
      expect(verdict.ok).toBe(true);
      const actual = await pathOfOpenFile(handle);
      if (actual !== null) {
        expect(actual).toBe(canonical);
      }
    } finally {
      await handle.close();
    }
  });
});

describe('the instructions that apply to a path', () => {
  it('resolves the instructions of the nested projects', async () => {
    await mkdir(join(workspace, '.git'), { recursive: true });
    await makeFile('AGENTS.md', 'the rules of the repository\n');
    await makeFile('packages/app/AGENTS.md', 'the rules of the application\n');
    await makeFile('packages/app/src/index.ts', 'export const a = 1;\n');

    const set = await findApplicableInstructions(
      workspace,
      join(workspace, 'packages/app/src/index.ts')
    );

    // The instructions of the repository apply to everything, and the
    // instructions of the application apply to its files.
    expect(set.files.map((file) => file.path)).toEqual([
      join(workspace, 'AGENTS.md'),
      join(workspace, 'packages/app/AGENTS.md'),
    ]);
    // The most specific instructions are applied last: they win.
    expect(set.files[1]?.precedence).toBeGreaterThan(set.files[0]?.precedence ?? 0);
  });

  it('resolves the instructions of the directories between the root and the target', async () => {
    await makeFile('AGENTS.md', 'root\n');
    await makeFile('packages/AGENTS.md', 'packages\n');
    await makeFile('packages/app/AGENTS.md', 'app\n');
    await makeFile('packages/app/src/index.ts', 'export const a = 1;\n');

    const set = await findApplicableInstructions(
      workspace,
      join(workspace, 'packages/app/src/index.ts')
    );

    expect(set.files.map((file) => file.scope)).toEqual([
      workspace,
      join(workspace, 'packages'),
      join(workspace, 'packages/app'),
    ]);
  });

  it('does not read the instructions that are above the workspace', async () => {
    await makeFile('AGENTS.md', 'the rules of the workspace\n');

    const set = await findApplicableInstructions(workspace, join(workspace, '..', 'elsewhere'));

    // The target is outside the workspace: only the instructions of the
    // workspace apply, and the refusal is reported.
    expect(set.files.map((file) => file.path)).toEqual([join(workspace, 'AGENTS.md')]);
    expect(set.skipped.some((file) => file.reason === 'outside-the-workspace')).toBe(true);
  });

  it('does not let a path escape the workspace with ..', async () => {
    await makeFile('AGENTS.md', 'the rules of the workspace\n');

    const set = await findApplicableInstructions(
      workspace,
      join(workspace, '..', '..', 'elsewhere')
    );

    expect(set.files.every((file) => isWithin(workspace, file.path))).toBe(true);
  });

  it('walks into a directory whose name starts with two dots', async () => {
    // `..cache` is a directory of the workspace, and not a traversal of a
    // parent: the instructions it holds apply to the files it holds.
    await makeFile('..cache/AGENTS.md', 'the rules of the cache\n');

    const set = await findApplicableInstructions(workspace, join(workspace, '..cache'));

    expect(set.files.map((file) => file.path)).toEqual([join(workspace, '..cache', 'AGENTS.md')]);
  });
});

describe('the instructions of a workspace', () => {
  it('takes the instructions of the repository and of the workspace', async () => {
    // The workspace is a directory of the repository: the instructions of
    // the repository apply to it, and the instructions of the workspace
    // are the most specific ones.
    await mkdir(join(workspace, '.git'), { recursive: true });
    await makeFile('AGENTS.md', 'the rules of the repository\n');
    await makeFile('packages/app/AGENTS.md', 'the rules of the application\n');

    const set = await resolveInstructions(join(workspace, 'packages/app'));

    expect(set.files.map((file) => file.path)).toEqual([
      join(workspace, 'AGENTS.md'),
      join(workspace, 'packages/app/AGENTS.md'),
    ]);
  });
});
