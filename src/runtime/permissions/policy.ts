// ============================================================================
// Permission Types
// ============================================================================

export type PermissionDecision = 'allow' | 'ask' | 'deny';

export interface PermissionRule {
  readonly tool: string; // exact name or glob pattern
  readonly decision: PermissionDecision;
  readonly patterns?: Readonly<Record<string, string>>; // argument patterns (regex)
}

export interface PermissionPolicy {
  decide(tool: string, args: Readonly<Record<string, unknown>>): PermissionDecision;
  addRule(rule: PermissionRule): void;
  removeRule(tool: string): boolean;
  getRules(): readonly PermissionRule[];
}

// ============================================================================
// Default Policies
// ============================================================================

export class DefaultDenyPolicy implements PermissionPolicy {
  decide(_tool: string, _args?: Readonly<Record<string, unknown>>): PermissionDecision {
    return 'deny';
  }

  addRule(): void {}
  removeRule(): boolean {
    return false;
  }
  getRules(): readonly PermissionRule[] {
    return [];
  }
}

export class ReadOnlyPolicy implements PermissionPolicy {
  private readonly readOnlyTools = new Set([
    'read',
    'list',
    'glob',
    'grep',
    'git_status',
    'git_diff',
    'git_log',
  ]);

  decide(tool: string, _args?: Readonly<Record<string, unknown>>): PermissionDecision {
    return this.readOnlyTools.has(tool) ? 'allow' : 'deny';
  }

  addRule(): void {}
  removeRule(): boolean {
    return false;
  }
  getRules(): readonly PermissionRule[] {
    return [];
  }
}

export class ConfiguredPermissionPolicy implements PermissionPolicy {
  private rules: PermissionRule[] = [];

  constructor(rules: PermissionRule[] = []) {
    this.rules = [...rules];
  }

  /**
   * The decision of the policy.
   *
   * A rule that carries patterns is more specific than a rule without: it
   * is the rule that scopes a decision to an exact action — a path, a
   * branch, a file. The most specific rule that matches wins, whatever
   * the order of the rules is: a rule that names a path must not be
   * shadowed by a rule that names only the tool.
   *
   * The decision is deterministic: the same rules and the same arguments
   * always give the same answer.
   */
  decide(tool: string, args: Readonly<Record<string, unknown>>): PermissionDecision {
    // The rules that carry patterns are the specific ones.
    for (const rule of this.rules) {
      if (!rule.patterns) continue;
      if (this.matchTool(rule.tool, tool) && this.matchPatterns(rule.patterns, args)) {
        return rule.decision;
      }
    }

    // Then the rules that name only the tool.
    for (const rule of this.rules) {
      if (rule.patterns) continue;
      if (this.matchTool(rule.tool, tool)) {
        return rule.decision;
      }
    }

    return 'deny'; // Default deny
  }

  addRule(rule: PermissionRule): void {
    this.rules.push(rule);
  }

  removeRule(tool: string): boolean {
    const index = this.rules.findIndex((r) => r.tool === tool);
    if (index >= 0) {
      this.rules.splice(index, 1);
      return true;
    }
    return false;
  }

  getRules(): readonly PermissionRule[] {
    return [...this.rules];
  }

  private matchTool(pattern: string, tool: string): boolean {
    if (pattern === tool) return true;
    if (pattern.includes('*')) {
      const regex = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`);
      return regex.test(tool);
    }
    return false;
  }

  private matchPatterns(
    patterns: Readonly<Record<string, string>>,
    args: Readonly<Record<string, unknown>>
  ): boolean {
    for (const [key, pattern] of Object.entries(patterns)) {
      const value = args[key];
      if (value === undefined) return false;
      const regex = new RegExp(pattern);
      if (!regex.test(String(value))) return false;
    }
    return true;
  }
}

// ============================================================================
// Built-in Rule Sets
// ============================================================================

export function createDefaultRules(): PermissionRule[] {
  return [
    { tool: 'read', decision: 'allow' },
    { tool: 'list', decision: 'allow' },
    { tool: 'glob', decision: 'allow' },
    { tool: 'grep', decision: 'allow' },
    { tool: 'git_status', decision: 'allow' },
    { tool: 'git_diff', decision: 'allow' },
    { tool: 'git_log', decision: 'allow' },
    { tool: 'write', decision: 'ask' },
    { tool: 'edit', decision: 'ask' },
    { tool: 'multi_edit', decision: 'ask' },
    { tool: 'shell', decision: 'ask' },
    { tool: 'git_commit', decision: 'ask' },
    { tool: 'git_push', decision: 'ask' },
  ];
}

export function createStrictRules(): PermissionRule[] {
  return [
    { tool: 'read', decision: 'allow' },
    { tool: 'list', decision: 'allow' },
    { tool: 'glob', decision: 'allow' },
    { tool: 'grep', decision: 'allow' },
    { tool: 'git_status', decision: 'allow' },
    { tool: 'git_diff', decision: 'allow' },
    { tool: 'git_log', decision: 'allow' },
    { tool: 'write', decision: 'deny' },
    { tool: 'edit', decision: 'deny' },
    { tool: 'multi_edit', decision: 'deny' },
    { tool: 'shell', decision: 'deny' },
    { tool: 'git_commit', decision: 'deny' },
    { tool: 'git_push', decision: 'deny' },
  ];
}
