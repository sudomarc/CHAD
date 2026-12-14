/**
 * Synchronous SQLite access with a runtime-appropriate driver.
 *
 * `better-sqlite3` is used whenever it can be loaded: Node, and Bun running
 * from source with the dependencies installed. A compiled Bun binary cannot
 * embed a native addon, so it falls back to the SQLite implementation built
 * into the Bun runtime. Both drivers expose the same small synchronous
 * surface used by the session store.
 */

import { createRequire } from 'node:module';

// ============================================================================
// Driver-independent interface
// ============================================================================

export interface SqliteRunResult {
  readonly changes: number;
}

export interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

// ============================================================================
// Driver shapes
//
// The drivers are loaded through `require` so a runtime without one of them
// can fall back to the other instead of failing to load the module.
// ============================================================================

interface DriverStatement {
  run(...params: unknown[]): { changes: number };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface DriverDatabase {
  exec(sql: string): void;
  prepare(sql: string): DriverStatement;
  close(): void;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

interface DriverConstructor {
  new (path: string): DriverDatabase;
}

// ============================================================================
// Adapters
// ============================================================================

class BetterSqlite3Database implements SqliteDatabase {
  constructor(private readonly db: DriverDatabase) {}

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    const statement = this.db.prepare(sql);
    return {
      run: (...params) => statement.run(...params),
      get: (...params) => statement.get(...params),
      all: (...params) => statement.all(...params),
    };
  }

  close(): void {
    this.db.close();
  }

  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    return this.db.transaction(fn);
  }
}

class BunSqliteDatabase implements SqliteDatabase {
  constructor(private readonly db: DriverDatabase) {}

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    const statement = this.db.prepare(sql);
    return {
      run: (...params) => statement.run(...params),
      get: (...params) => statement.get(...params),
      all: (...params) => statement.all(...params),
    };
  }

  close(): void {
    this.db.close();
  }

  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    return this.db.transaction(fn);
  }
}

// ============================================================================
// Driver selection
// ============================================================================

/**
 * Open a SQLite database with whichever driver the runtime supports.
 *
 * The failure of one driver is not fatal: the other one is tried instead.
 * When neither is available the error names both, so the cause is clear.
 */
export function openSqliteDatabase(path: string): SqliteDatabase {
  const require = createRequire(import.meta.url);
  const failures: string[] = [];

  try {
    const Database = require('better-sqlite3') as DriverConstructor;
    return new BetterSqlite3Database(new Database(path));
  } catch (error) {
    failures.push(`better-sqlite3: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const { Database } = require('bun:sqlite') as { Database: DriverConstructor };
    return new BunSqliteDatabase(new Database(path));
  } catch (error) {
    failures.push(`bun:sqlite: ${error instanceof Error ? error.message : String(error)}`);
  }

  throw new Error(`No SQLite driver available (${failures.join('; ')})`);
}
