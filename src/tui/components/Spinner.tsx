/**
 * Minimal terminal spinner.
 *
 * Implemented locally instead of using an external package so the whole TUI
 * stays ESM (a CommonJS dependency would break the compiled binary).
 */

import { Text } from 'ink';
import { useEffect, useState } from 'react';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

interface SpinnerProps {
  readonly color?: string;
  readonly intervalMs?: number;
}

export function Spinner({ color, intervalMs = 80 }: SpinnerProps) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((current) => (current + 1) % FRAMES.length);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return <Text color={color}>{FRAMES[frame] ?? FRAMES[0]}</Text>;
}
