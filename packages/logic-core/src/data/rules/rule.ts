import GridData from '../grid.js';
import { Mode, RuleState } from '../primitives.js';
import Instruction from '../instruction.js';
import type { ValidationCache } from '../validation/validationCache.js';

export interface SearchVariant {
  description: string;
  rule: Rule;
}

export default abstract class Rule extends Instruction {
  /**
   * Validate the grid against this rule.
   *
   * @param grid The grid to validate.
   * @param cache Optional cache provided when the caller of `validateGrid` opted in to
   * incremental validation. When present, the rule may store stateful data via
   * `cache.getOrCreateEntry`, falling back to a full validation whenever the cached state
   * is unusable. Implementations may ignore the cache entirely.
   */
  public abstract validateGrid(
    grid: GridData,
    cache?: ValidationCache
  ): RuleState;

  public abstract get searchVariants(): SearchVariant[];

  public searchVariant(): SearchVariant {
    return {
      description: this.explanation,
      rule: this,
    };
  }

  public modeVariant(_mode: Mode): Rule | null {
    return this as Rule;
  }

  /**
   * Whether only one instance of this rule is allowed in a grid.
   */
  public get isSingleton(): boolean {
    return false;
  }
}

export const instance = undefined;
