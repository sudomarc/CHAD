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

  it('does not report a trailing newline as a change', () => {
    const diff = computeFileDiff('a.txt', 'one\ntwo', 'one\ntwo\n');

    expect(diff.added).toBe(0);
    expect(diff.removed).toBe(0);
  });
});
