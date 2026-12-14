/**
 * The change carried by the result of the file tools.
 *
 * The interface shows the lines that changed: the tool result must carry
 * the real content of the file before and after the change.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.after).toContain('content truncated');
    expect(result.diff?.after.length).toBeLessThan(100_000);
  });

  it('cuts the content of a large file that is overwritten', async () => {
    await writeFile(join(workspace, 'big.txt'), 'y'.repeat(200_000), 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'small\n' }, context());

    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.before).toContain('content truncated');
    // Only the beginning of the file is read: the whole file is not loaded.
    expect(result.diff?.before.length).toBeLessThan(70_000);
  });

  it('keeps a character that is cut by the limit whole', async () => {
    // The limit falls in the middle of a character of several bytes.
    const filler = 'é'.repeat(40_000);
    await writeFile(join(workspace, 'big.txt'), filler, 'utf-8');

    const tool = new WriteTool();
    const result = await tool.call({ path: 'big.txt', content: 'small\n' }, context());

    // The character is not replaced by the mark of an incomplete sequence.
    expect(result.diff?.before).not.toContain('�');
    expect(result.diff?.before).toContain('é'.repeat(30_000));
    // The part of the file that was not read is marked.
    expect(result.diff?.truncated).toBe(true);
    expect(result.diff?.before).toContain('the rest of the file was not read');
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
