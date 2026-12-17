/**
 * OpenPeach QA — Byte-Budget CI Guard (Peach Section 03)
 *
 * Enforces per-module and total startup bundle byte budgets in CI,
 * returning structured pass/fail reports with exact signed deltas and overflow bytes.
 */

export interface ByteBudgetConfig {
  /** Maximum allowed total startup bundle size in bytes. */
  totalMaxBytes: number;
  /** Optional per-module maximum byte budgets keyed by module name. */
  modules?: Record<string, number>;
  /** Whether unbudgeted modules are permitted (still counted toward total). Defaults to true. */
  allowUnknownModules?: boolean;
}

export interface ModuleBudgetResult {
  module: string;
  actualBytes: number;
  budgetBytes: number | null;
  /** Signed delta (`actualBytes - budgetBytes`), or `0` if unbudgeted and allowed. */
  deltaBytes: number;
  /** Exact bytes over budget (`Math.max(0, deltaBytes)`), or `actualBytes` if unknown and disallowed. */
  overflowBytes: number;
  passed: boolean;
}

export interface ByteBudgetReport {
  passed: boolean;
  totalActualBytes: number;
  totalBudgetBytes: number;
  /** Signed delta (`totalActualBytes - totalBudgetBytes`). Negative means headroom remaining. */
  totalDeltaBytes: number;
  /** Exact bytes exceeding total budget (`Math.max(0, totalDeltaBytes)`). */
  totalOverflowBytes: number;
  modules: ModuleBudgetResult[];
  /** Budgeted modules absent from the measurements; any entry fails the report. */
  missingModules: string[];
  violations: string[];
}

export class ByteBudgetGuard {
  private readonly totalMaxBytes: number;
  private readonly moduleBudgets: Record<string, number>;
  private readonly allowUnknownModules: boolean;

  constructor(config: ByteBudgetConfig) {
    if (!Number.isFinite(config.totalMaxBytes) || config.totalMaxBytes < 0) {
      throw new RangeError(
        `ByteBudgetGuard: totalMaxBytes (${config.totalMaxBytes}) must be a non-negative finite number`
      );
    }

    const moduleBudgets: Record<string, number> = {};
    for (const [name, limit] of Object.entries(config.modules ?? {})) {
      if (!Number.isFinite(limit) || limit < 0) {
        throw new RangeError(
          `ByteBudgetGuard: budget for module "${name}" (${limit}) must be a non-negative finite number`
        );
      }
      moduleBudgets[name] = limit;
    }

    this.totalMaxBytes = config.totalMaxBytes;
    this.moduleBudgets = moduleBudgets;
    this.allowUnknownModules = config.allowUnknownModules ?? true;
  }

  /**
   * Evaluates measured module byte sizes against per-module and total startup budgets.
   */
  evaluate(measuredModules: Record<string, number>): ByteBudgetReport {
    const violations: string[] = [];
    const modules: ModuleBudgetResult[] = [];
    let totalActualBytes = 0;

    const moduleNames = Object.keys(measuredModules).sort();
    for (const moduleName of moduleNames) {
      const actualBytes = measuredModules[moduleName]!;
      if (!Number.isFinite(actualBytes) || actualBytes < 0) {
        throw new RangeError(
          `ByteBudgetGuard.evaluate: measured size for "${moduleName}" (${actualBytes}) must be a non-negative finite number`
        );
      }
      totalActualBytes += actualBytes;

      const hasBudget = Object.prototype.hasOwnProperty.call(this.moduleBudgets, moduleName);
      if (hasBudget) {
        const budgetBytes = this.moduleBudgets[moduleName]!;
        const deltaBytes = actualBytes - budgetBytes;
        const overflowBytes = Math.max(0, deltaBytes);
        const passed = actualBytes <= budgetBytes;

        if (!passed) {
          violations.push(
            `Module "${moduleName}" exceeded byte budget by ${overflowBytes} bytes (actual: ${actualBytes}, budget: ${budgetBytes})`
          );
        }

        modules.push({
          module: moduleName,
          actualBytes,
          budgetBytes,
          deltaBytes,
          overflowBytes,
          passed,
        });
      } else {
        const passed = this.allowUnknownModules;
        const overflowBytes = passed ? 0 : actualBytes;
        if (!passed) {
          violations.push(
            `Module "${moduleName}" is not listed in budget config (${actualBytes} bytes)`
          );
        }
        modules.push({
          module: moduleName,
          actualBytes,
          budgetBytes: null,
          deltaBytes: passed ? 0 : actualBytes,
          overflowBytes,
          passed,
        });
      }
    }

    const missingModules = Object.keys(this.moduleBudgets)
      .filter((moduleName) => !Object.prototype.hasOwnProperty.call(measuredModules, moduleName))
      .sort();
    for (const moduleName of missingModules) {
      violations.push(
        `Module "${moduleName}" has a byte budget (${this.moduleBudgets[moduleName]} bytes) but was not measured`
      );
    }

    const totalDeltaBytes = totalActualBytes - this.totalMaxBytes;
    const totalOverflowBytes = Math.max(0, totalDeltaBytes);
    const totalPassed = totalActualBytes <= this.totalMaxBytes;

    if (!totalPassed) {
      violations.push(
        `Total startup bundle exceeded byte budget by ${totalOverflowBytes} bytes (actual: ${totalActualBytes}, budget: ${this.totalMaxBytes})`
      );
    }

    const passed = totalPassed && missingModules.length === 0 && modules.every((m) => m.passed);

    return {
      passed,
      totalActualBytes,
      totalBudgetBytes: this.totalMaxBytes,
      totalDeltaBytes,
      totalOverflowBytes,
      modules,
      missingModules,
      violations,
    };
  }

  /**
   * Evaluates budgets and throws an Error with all violations if any budget is exceeded.
   */
  assert(measuredModules: Record<string, number>): ByteBudgetReport {
    const report = this.evaluate(measuredModules);
    if (!report.passed) {
      throw new Error(`ByteBudgetGuard failed:\n- ${report.violations.join('\n- ')}`);
    }
    return report;
  }

  /**
   * Utility for computing exact UTF-8 or binary byte lengths from module contents.
   */
  static measureBuffers(
    buffers: Record<string, Uint8Array | ArrayBuffer | string>
  ): Record<string, number> {
    const encoder = new TextEncoder();
    const result: Record<string, number> = {};
    for (const [name, payload] of Object.entries(buffers)) {
      if (typeof payload === 'string') {
        result[name] = encoder.encode(payload).byteLength;
      } else if (payload instanceof Uint8Array) {
        result[name] = payload.byteLength;
      } else {
        result[name] = payload.byteLength;
      }
    }
    return result;
  }
}
