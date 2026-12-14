/**
 * Line diff: the difference between the content of a file before and after
 * a change.
 */

import { describe, expect, it } from 'vitest';
import { computeFileDiff } from '../src/runtime/tools/diff.js';

describe('computeFileDiff', () => {
  it('reports no change for identical contents', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one\ntwo\n');

    expect(diff.added).toBe(0);
    expect(diff.removed).toBe(0);
    expect(diff.hunks).toHaveLength(0);
  });

  it('reports every line of a new file as added', () => {
    const diff = computeFileDiff('a.txt', '', 'one\ntwo\n');

    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(0);
    const kinds = diff.hunks.flatMap((hunk) => hunk.lines.map((line) => line.kind));
    expect(kinds).toEqual(['added', 'added']);
  });

  it('reports the lines that changed', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\nthree\n', 'one\nTWO\nthree\n');

    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);

    const lines = diff.hunks.flatMap((hunk) => hunk.lines);
    const removed = lines.filter((line) => line.kind === 'removed');
    const added = lines.filter((line) => line.kind === 'added');

    expect(removed.map((line) => line.text)).toEqual(['two']);
    expect(added.map((line) => line.text)).toEqual(['TWO']);
  });

  it('keeps the unchanged lines around the change as context', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n');
    const after = ['a', 'b', 'c', 'd', 'X', 'f', 'g', 'h'].join('\n');

    const diff = computeFileDiff('a.txt', before, after, { context: 1 });
    const lines = diff.hunks.flatMap((hunk) => hunk.lines);

    // The context is one line on each side of the change.
    expect(lines.map((line) => line.text)).toEqual(['d', 'e', 'X', 'f']);
    expect(lines[0]?.kind).toBe('context');
    expect(lines[1]?.kind).toBe('removed');
    expect(lines[2]?.kind).toBe('added');
    expect(lines[3]?.kind).toBe('context');
  });

  it('numbers the lines of both versions', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one\nTWO\n');
    const lines = diff.hunks.flatMap((hunk) => hunk.lines);

    const removed = lines.find((line) => line.kind === 'removed');
    const added = lines.find((line) => line.kind === 'added');

    expect(removed?.oldNumber).toBe(2);
    expect(removed?.newNumber).toBeUndefined();
    expect(added?.newNumber).toBe(2);
    expect(added?.oldNumber).toBeUndefined();
  });

  it('separates the changes that are far from each other', () => {
    const before = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const after = before.replace('line 2', 'LINE 2').replace('line 35', 'LINE 35');

    const diff = computeFileDiff('a.txt', before, after, { context: 1 });

    expect(diff.hunks).toHaveLength(2);
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(2);
  });

  it('cuts a diff that is too large and says how many lines are missing', () => {
    const before = Array.from({ length: 100 }, (_, index) => `old ${index}`).join('\n');
    const after = Array.from({ length: 100 }, (_, index) => `new ${index}`).join('\n');

    const diff = computeFileDiff('a.txt', before, after, { maxLines: 10 });

    expect(diff.truncated).toBe(true);
    expect(diff.omittedLines).toBeGreaterThan(0);
    expect(diff.hunks.flatMap((hunk) => hunk.lines)).toHaveLength(10);
    // The counts describe the whole change, not only the part that is shown.
    expect(diff.added).toBe(100);
    expect(diff.removed).toBe(100);
  });

  it('handles a file that is emptied', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', '');

    expect(diff.added).toBe(0);
    expect(diff.removed).toBe(2);
  });

  it('reports the removal of the last newline of a file', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo', 'one\ntwo\n');

    // The lines are the same: only the newline that closes the last one is
    // different. The change is shown anyway, otherwise the interface would
    // say that nothing changed.
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);

    const lines = diff.hunks.flatMap((hunk) => hunk.lines);
    const removed = lines.find((line) => line.kind === 'removed');
    const added = lines.find((line) => line.kind === 'added');

    expect(removed?.text).toBe('two');
    expect(removed?.noNewline).toBe(true);
    expect(added?.text).toBe('two');
    // The new side is closed by a newline: it carries no marker.
    expect(added?.noNewline).toBeUndefined();
  });

  it('marks the last line of a file that is not closed by a newline', () => {
    // The last line of the new file is not closed by a newline: the marker
    // of the unified format is written under it, even when the line itself
    // did not change.
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one');

    const lines = diff.hunks.flatMap((hunk) => hunk.lines);
    const added = lines.find((line) => line.kind === 'added');
    const context = lines.find((line) => line.kind === 'context');

    expect(added?.text).toBe('one');
    expect(added?.noNewline).toBe(true);
    // The line of the old file that was removed is closed by a newline.
    expect(context).toBeUndefined();
  });

  it('marks the last line when neither file is closed by a newline', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo', 'ONE\ntwo');

    const lines = diff.hunks.flatMap((hunk) => hunk.lines);
    const context = lines.find((line) => line.kind === 'context');

    expect(context?.text).toBe('two');
    expect(context?.noNewline).toBe(true);
  });

  it('reports no change when both contents end the same way', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one\ntwo\n');

    expect(diff.added).toBe(0);
    expect(diff.removed).toBe(0);
  });

  it('gives the position of a file that is created', () => {
    const diff = computeFileDiff('a.txt', '', 'one\ntwo\n');

    // The unified format starts a created file at the line zero of the old
    // side.
    expect(diff.hunks[0]?.oldStart).toBe(0);
    expect(diff.hunks[0]?.oldCount).toBe(0);
    expect(diff.hunks[0]?.newStart).toBe(1);
    expect(diff.hunks[0]?.newCount).toBe(2);
  });

  it('gives the position of a file that is emptied', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', '');

    expect(diff.hunks[0]?.oldStart).toBe(1);
    expect(diff.hunks[0]?.oldCount).toBe(2);
    expect(diff.hunks[0]?.newStart).toBe(0);
    expect(diff.hunks[0]?.newCount).toBe(0);
  });

  it('gives the position of an insertion in the middle of a file', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one\nnew\ntwo\n', { context: 0 });

    // The old side has no line: the position is the line before the
    // insertion.
    expect(diff.hunks[0]?.oldStart).toBe(1);
    expect(diff.hunks[0]?.oldCount).toBe(0);
    expect(diff.hunks[0]?.newStart).toBe(2);
    expect(diff.hunks[0]?.newCount).toBe(1);
  });

  it('gives the position of an insertion after two lines', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'one\ntwo\nnew\n', { context: 0 });

    expect(diff.hunks[0]?.oldStart).toBe(2);
    expect(diff.hunks[0]?.oldCount).toBe(0);
    expect(diff.hunks[0]?.newStart).toBe(3);
    expect(diff.hunks[0]?.newCount).toBe(1);
  });

  it('gives the position of the new side of a hunk that starts with a removed line', () => {
    const before = '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n';
    const after = 'X\n2\n3\n4\n5\n6\n7\n8\n9\nY\n';
    const diff = computeFileDiff('a.txt', before, after);

    // The first hunk starts with a removed line: the new side still starts
    // at the first line of the file.
    expect(diff.hunks[0]?.oldStart).toBe(1);
    expect(diff.hunks[0]?.oldCount).toBe(4);
    expect(diff.hunks[0]?.newStart).toBe(1);
    expect(diff.hunks[0]?.newCount).toBe(4);
  });

  it('gives the position of the old side of a hunk that starts with an added line', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo\n', 'new\none\ntwo\n');

    expect(diff.hunks[0]?.oldStart).toBe(1);
    expect(diff.hunks[0]?.oldCount).toBe(2);
    expect(diff.hunks[0]?.newStart).toBe(1);
    expect(diff.hunks[0]?.newCount).toBe(3);
  });

  it('does not exceed the limits of the runtime with a large change', () => {
    // The change is larger than the number of arguments a spread can take.
    const before = `x${'\n'.repeat(63_998)}y`;
    const after = `z${'\n'.repeat(63_998)}w`;

    const diff = computeFileDiff('a.txt', before, after);

    expect(diff.added).toBe(63_999);
    expect(diff.removed).toBe(63_999);
  });
});
