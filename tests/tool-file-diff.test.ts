/**
 * The change carried by the result of the file tools.
 *
 * The interface shows the lines that changed: the tool result must carry
 * the real content of the file before and after the change.
 */

import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditTool, MultiEditTool, WriteTool } from '../src/runtime/tools/filesystem.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chad-diff-tools-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function context() {
  return { workspaceRoot: workspace, abortSignal: new AbortController().signal };
}

describe('WriteTool', () => {
  it('carries the content before and after the change', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\n', 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'a.txt', content: 'one\nTWO\n' }, context());

    expect(result.error).toBeUndefined();
    expect(result.diff?.path).toBe('a.txt');
    expect(result.diff?.before).toBe('one\ntwo\n');
    expect(result.diff?.after).toBe('one\nTWO\n');
    // The summary of the tool stays in the output: the change is not copied
    // into the text that is sent to the model.
    expect(result.output).toBe('Written a.txt');
    expect(result.output).not.toContain('TWO');
  });

  it('reports an empty content before the creation of a file', async () => {
    const tool = new WriteTool();
    const result = await tool.call({ path: 'new.txt', content: 'hello\n' }, context());

    expect(result.diff?.before).toBe('');
    expect(result.diff?.after).toBe('hello\n');
    expect(await readFile(join(workspace, 'new.txt'), 'utf-8')).toBe('hello\n');
  });

  it('cuts a content that is too large and says so', async () => {
    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'x'.repeat(100_000) }, context());

    // The fact that the content is cut is carried beside the content, not
    // inside it: a marker in the text would look like a change of the file.
    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.after).not.toContain('content truncated');
    expect(result.diff?.after.length).toBe(64_000);
  });

  it('cuts the content of a large file that is overwritten', async () => {
    await writeFile(join(workspace, 'big.txt'), 'y'.repeat(200_000), 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'small\n' }, context());

    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.before).not.toContain('content truncated');
    // Only the beginning of the file is read: the whole file is not loaded.
    expect(result.diff?.before.length).toBeLessThanOrEqual(64_000);
  });

  it('keeps a character that is cut by the limit whole', async () => {
    // The limit falls in the middle of a character of several bytes.
    const filler = 'é\n'.repeat(32_001);
    await writeFile(join(workspace, 'big.txt'), filler, 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'small\n' }, context());

    // The character is not replaced by the mark of an incomplete sequence.
    expect(result.diff?.before).not.toContain('�');
    expect(result.diff?.before.length).toBeLessThanOrEqual(64_000);
    // The part of the file that was not read is marked beside the content.
    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.before).not.toContain('the rest of the file was not read');
  });

  it('keeps a character of two units whole when the limit falls in the middle of it', async () => {
    // The limit falls between the two units of a character.
    const filler = `${'a'.repeat(63_999)}😀tail`;
    await writeFile(join(workspace, 'big.txt'), filler, 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'small\n' }, context());

    expect(result.diff?.before).not.toContain('�');
    // The character is either whole or absent: a half of it would be a
    // broken text.
    expect(result.diff?.before).not.toContain('\uD83D');
    expect(result.diff?.truncated).toBe(true);
  });

  it('cuts the two sides at the same place', async () => {
    // The file holds more characters than the limit: the two sides must be
    // cut at the same character, or the tail of the file would look like a
    // change.
    const content = 'é\n'.repeat(32_001);
    await writeFile(join(workspace, 'big.txt'), content, 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content }, context());

    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.before).toBe(result.diff?.after);
  });

  it('does not show the tail of a file as a change', async () => {
    // The file holds more bytes than the limit but fewer characters: the
    // two sides must be cut on the characters, or the tail would look like
    // an addition.
    const content = 'é\n'.repeat(21_400);
    await writeFile(join(workspace, 'big.txt'), content, 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content }, context());

    expect(result.diff?.before).toBe(result.diff?.after);
    expect(result.diff?.truncated).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)('writes a file whose content cannot be read', async () => {
    const path = join(workspace, 'locked.txt');
    await writeFile(path, 'secret\n', 'utf-8');
    // The file can be written but not read.
    await chmod(path, 0o200);

    try {
      const tool = new WriteTool();
      const result = await tool.call({ path: 'locked.txt', content: 'new\n' }, context());

      // The write is not refused because the change could not be
      // computed: the change then says that the previous content is
      // unknown.
      expect(result.error).toBeUndefined();
      expect(result.diff?.beforeUnavailable).toBe(true);
    } finally {
      await chmod(path, 0o600);
    }

    expect(await readFile(path, 'utf-8')).toBe('new\n');
  });
});

describe('EditTool', () => {
  it('carries the content before and after the change', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\nthree\n', 'utf-8');

    const tool = new EditTool();
    const result = await tool.call(
      { path: 'a.txt', oldString: 'two', newString: 'TWO' },
      context()
    );

    expect(result.error).toBeUndefined();
    expect(result.diff?.before).toBe('one\ntwo\nthree\n');
    expect(result.diff?.after).toBe('one\nTWO\nthree\n');
    expect(await readFile(join(workspace, 'a.txt'), 'utf-8')).toBe('one\nTWO\nthree\n');
  });

  it('carries no change when the edit failed', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\n', 'utf-8');

    const tool = new EditTool();
    const result = await tool.call(
      { path: 'a.txt', oldString: 'missing', newString: 'x' },
      context()
    );

    expect(result.error).toBeDefined();
    expect(result.diff).toBeUndefined();
  });
});

describe('MultiEditTool', () => {
  it('carries the content before and after every edit', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\nthree\n', 'utf-8');

    const tool = new MultiEditTool();
    const result = await tool.call(
      {
        path: 'a.txt',
        edits: [
          { oldString: 'one', newString: 'ONE' },
          { oldString: 'three', newString: 'THREE' },
        ],
      },
      context()
    );

    expect(result.error).toBeUndefined();
    expect(result.diff?.before).toBe('one\ntwo\nthree\n');
    expect(result.diff?.after).toBe('ONE\ntwo\nTHREE\n');
  });

  it('carries no change when an edit failed', async () => {
    await writeFile(join(workspace, 'a.txt'), 'one\n', 'utf-8');

    const tool = new MultiEditTool();
    const result = await tool.call(
      { path: 'a.txt', edits: [{ oldString: 'missing', newString: 'x' }] },
      context()
    );

    expect(result.error).toBeDefined();
    expect(result.diff).toBeUndefined();
  });
});
