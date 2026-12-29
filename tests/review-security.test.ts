/**
 * Regressions of the 2026-12-29 review, cycle 1: correction and security.
 */

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionStore } from '../src/runtime/sessions/store.js';
import { EditTool, MultiEditTool, ReadTool } from '../src/runtime/tools/filesystem.js';
import { GitCommitTool, GitPushTool } from '../src/runtime/tools/git.js';
import { ShellTool } from '../src/runtime/tools/shell.js';
import { redactSecrets } from '../src/security/redaction.js';

let workspace: string;
const context = () => ({
  workspaceRoot: workspace,
  abortSignal: new AbortController().signal,
});

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-review-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('the edit tools replace text literally', () => {
  it('keeps $$ and $& of the new string as text', async () => {
    await writeFile(join(workspace, 'a.txt'), 'price = OLD\n', 'utf-8');
    const result = await new EditTool().call(
      { path: 'a.txt', oldString: 'OLD', newString: '$$5 and $&' },
      context()
    );
    expect(result.error).toBeUndefined();
    expect(await readFile(join(workspace, 'a.txt'), 'utf-8')).toBe('price = $$5 and $&\n');
  });

  it('refuses an empty old string in a multi edit', async () => {
    await writeFile(join(workspace, 'b.txt'), 'abc', 'utf-8');
    const result = await new MultiEditTool().call(
      { path: 'b.txt', edits: [{ oldString: '', newString: 'X' }] },
      context()
    );
    expect(result.error).toMatch(/validation/i);
    expect(await readFile(join(workspace, 'b.txt'), 'utf-8')).toBe('abc');
  });

  it('refuses an ambiguous multi edit without replaceAll', async () => {
    await writeFile(join(workspace, 'c.txt'), 'x x', 'utf-8');
    const result = await new MultiEditTool().call(
      { path: 'c.txt', edits: [{ oldString: 'x', newString: 'y' }] },
      context()
    );
    expect(result.error).toMatch(/multiple occurrences/i);
    expect(await readFile(join(workspace, 'c.txt'), 'utf-8')).toBe('x x');
  });
});

describe('the files that hold a secret are refused', () => {
  it.each(['prod.env', '.envrc', '.git-credentials', 'credentials', 'auth.json', '.pgpass'])(
    'refuses to read %s',
    async (name) => {
      await writeFile(join(workspace, name), 'TOKEN=synthetic\n', 'utf-8');
      const result = await new ReadTool().call({ path: name }, context());
      expect(result.error).toMatch(/secret/i);
      expect(result.output).toBeUndefined();
    }
  );

  it('redacts a named token whatever its prefix is', () => {
    expect(redactSecrets('GITHUB_TOKEN=synthetic-value')).not.toContain('synthetic-value');
    expect(redactSecrets('MY_SECRET=synthetic-value')).not.toContain('synthetic-value');
  });
});

describe('the git tools cannot be turned into another command', () => {
  const recordingShell = (calls: string[][]) =>
    ({
      call: async (args: { command: string[] }) => {
        calls.push(args.command);
        return { toolCallId: '', name: 'shell', output: 'ok' };
      },
    }) as unknown as ShellTool;

  it('refuses a push whose remote or branch is an option or a refspec', async () => {
    const calls: string[][] = [];
    const tool = new GitPushTool(recordingShell(calls));
    for (const args of [
      { remote: '--all', branch: 'main' },
      { remote: 'origin', branch: ':main' },
      { remote: 'origin', branch: '+HEAD:main' },
    ]) {
      const result = await tool.call(args, context());
      expect(result.error).toMatch(/plain names/i);
    }
    expect(calls).toEqual([]);
    const ok = await tool.call({ remote: 'origin', branch: 'feat/x-1' }, context());
    expect(ok.error).toBeUndefined();
    expect(calls).toEqual([['git', 'push', 'origin', 'feat/x-1']]);
  });

  it('refuses to stage a secret file and ends the options before the files', async () => {
    const calls: string[][] = [];
    const tool = new GitCommitTool(recordingShell(calls));
    const refused = await tool.call({ message: 'x', files: ['-f', '.env'] }, context());
    expect(refused.error).toMatch(/secret/i);
    expect(calls).toEqual([]);
    await tool.call({ message: 'x', files: ['note.txt'] }, context());
    expect(calls[0]).toEqual(['git', 'add', '--', 'note.txt']);
  });

  it('does not stage a secret file when everything is staged', async () => {
    const shell = new ShellTool();
    const run = (command: string[]) =>
      shell.call({ command, timeoutSeconds: 10 }, context());
    await run(['git', 'init', '-q']);
    await writeFile(join(workspace, '.env'), 'TOKEN=synthetic\n', 'utf-8');
    await writeFile(join(workspace, 'note.txt'), 'hello\n', 'utf-8');
    process.env.GIT_AUTHOR_NAME = 'Review';
    process.env.GIT_AUTHOR_EMAIL = 'review@example.invalid';
    process.env.GIT_COMMITTER_NAME = 'Review';
    process.env.GIT_COMMITTER_EMAIL = 'review@example.invalid';
    const result = await new GitCommitTool(shell).call(
      { message: 'init', addAll: true },
      context()
    );
    expect(result.error).toBeUndefined();
    const listed = await run(['git', 'ls-files']);
    expect(listed.output).toContain('note.txt');
    expect(listed.output).not.toContain('.env');
  });
});

describe('the shell tool does not hand the keys to a command', () => {
  it('does not inherit secret-shaped variables', async () => {
    process.env.CHAD_REVIEW_API_KEY = 'synthetic-key';
    try {
      const result = await new ShellTool().call(
        { command: ['sh', '-c', 'echo "[$CHAD_REVIEW_API_KEY]"'], timeoutSeconds: 5 },
        context()
      );
      expect(result.output).toBe('[]\n');
    } finally {
      Reflect.deleteProperty(process.env, 'CHAD_REVIEW_API_KEY');
    }
  });

  it('refuses a supplied variable that changes what executes', async () => {
    const result = await new ShellTool().call(
      {
        command: ['true'],
        env: { LD_PRELOAD: '/tmp/evil.so' },
        timeoutSeconds: 5,
      },
      context()
    );
    expect(result.error).toMatch(/LD_PRELOAD/);
  });
});

describe('the session history is private', () => {
  it('creates the database with the mode 0600', async () => {
    const dbPath = join(workspace, '.chad', 'sessions.db');
    new SessionStore(dbPath);
    expect((await stat(dbPath)).mode & 0o777).toBe(0o600);
  });
});
