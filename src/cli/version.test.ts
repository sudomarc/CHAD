import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __version__ } from "./version.ts";

test("CLI version matches the canonical package.json version", () => {
  const packageJson = JSON.parse(
    readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8"),
  ) as { version: string };

  expect(__version__).toBe(packageJson.version);
});
