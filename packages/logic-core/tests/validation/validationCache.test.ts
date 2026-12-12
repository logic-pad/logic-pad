import { describe, expect, test } from 'bun:test';
import GridData from '../../src/data/grid.js';
import Rule, { SearchVariant } from '../../src/data/rules/rule.js';
import {
  Color,
  Position,
  RuleState,
  State,
} from '../../src/data/primitives.js';
import validateGrid from '../../src/data/validation/validate.js';
import {
  ValidationCache,
  ValidationEntry,
} from '../../src/data/validation/validationCache.js';

/**
 * Records what the ValidationCache exposes to a rule on each pass.
 */
class EntryProbe implements ValidationEntry {
  public passes = 0;
  public readonly diffs: (readonly Position[] | null)[] = [];

  public clone(): EntryProbe {
    const copy = new EntryProbe();
    copy.passes = this.passes;
    copy.diffs.push(...this.diffs);
    return copy;
  }
}

class ProbingRule extends Rule {
  public readonly title = 'Probing Rule';
  public lastEntry: EntryProbe | null = null;

  public get id(): string {
    return 'probing_rule';
  }

  public get explanation(): string {
    return 'test rule that records cache signals';
  }

  public get searchVariants(): SearchVariant[] {
    return [];
  }

  public createExampleGrid(): GridData {
    return GridData.create(0, 0);
  }

  public copyWith(): this {
    return this;
  }

  public validateGrid(_grid: GridData, cache?: ValidationCache): RuleState {
    if (cache) {
      this.lastEntry = cache.getOrCreateEntry(this, () => new EntryProbe());
      this.lastEntry.passes++;
      this.lastEntry.diffs.push(cache.getChangedTiles(this));
    }
    return { state: State.Incomplete };
  }
}

const paint = (grid: GridData, x: number, y: number, color: Color): GridData =>
  grid.withTiles(() => grid.setTile(x, y, t => t.withColor(color)));

describe('ValidationCache', () => {
  test('changedTiles reports null on the first pass and diffs afterwards', () => {
    const rule = new ProbingRule();
    const grid = GridData.create(3, 2).addRule(rule);
    const cache = new ValidationCache();

    validateGrid(grid, null, cache);
    expect(rule.lastEntry?.diffs).toEqual([null]);

    const edited = paint(grid, 1, 1, Color.Dark);
    validateGrid(edited, null, cache);
    expect(rule.lastEntry?.diffs[1]).toEqual([{ x: 1, y: 1 }]);

    validateGrid(edited, null, cache);
    expect(rule.lastEntry?.diffs[2]).toEqual([]);
  });

  test('a resize invalidates the diff and evicts all entries', () => {
    const rule = new ProbingRule();
    let grid = GridData.create(3, 2).addRule(rule);
    const cache = new ValidationCache();
    validateGrid(grid, null, cache);
    const entry = rule.lastEntry;
    grid = paint(grid, 0, 0, Color.Dark);
    validateGrid(grid, null, cache);
    expect(rule.lastEntry?.diffs[1]).toEqual([{ x: 0, y: 0 }]);
    validateGrid(grid.resize(5, 3), null, cache);
    // The replacement entry starts over with a null diff.
    expect(rule.lastEntry).not.toBe(entry);
    expect(rule.lastEntry?.diffs).toEqual([null]);
  });

  test('entries persist across passes and are evicted when the rule leaves the grid', () => {
    const rule = new ProbingRule();
    let grid = GridData.create(3, 3).addRule(rule);
    const cache = new ValidationCache();

    validateGrid(grid, null, cache);
    const entry = rule.lastEntry;
    expect(entry?.passes).toBe(1);

    grid = paint(grid, 2, 2, Color.Light);
    validateGrid(grid, null, cache);
    expect(rule.lastEntry).toBe(entry);
    expect(entry?.passes).toBe(2);

    // While the rule is not part of the grid, its entry must be evicted.
    grid = grid.removeRule(rule);
    validateGrid(grid, null, cache);
    expect(rule.lastEntry).toBe(entry);
    expect(entry?.passes).toBe(2);

    grid = grid.addRule(rule);
    validateGrid(grid, null, cache);
    expect(rule.lastEntry).not.toBe(entry);
    expect(rule.lastEntry?.passes).toBe(1);
    // The replacement timeline starts over, so the first diff is null.
    expect(rule.lastEntry?.diffs).toEqual([null]);
  });

  test('clones fork the timeline and entry state', () => {
    const rule = new ProbingRule();
    const grid = GridData.create(4, 4).addRule(rule);
    const cache = new ValidationCache();
    validateGrid(grid, null, cache);
    const parentEntry = rule.lastEntry;

    const fork = cache.clone();
    expect(fork).not.toBe(cache);

    // Advance the fork along one branch...
    const branch = paint(grid, 0, 0, Color.Dark);
    validateGrid(branch, null, fork);
    const forkEntry = rule.lastEntry;
    expect(forkEntry).not.toBe(parentEntry);
    expect(forkEntry?.passes).toBe(2);
    expect(forkEntry?.diffs[1]).toEqual([{ x: 0, y: 0 }]);

    // ...and the parent along another; the parent must not see the branch edit.
    const other = paint(grid, 3, 3, Color.Light);
    validateGrid(other, null, cache);
    expect(rule.lastEntry).toBe(parentEntry);
    expect(parentEntry?.passes).toBe(2);
    expect(parentEntry?.diffs[1]).toEqual([{ x: 3, y: 3 }]);
  });

  test('a clone made mid-timeline keeps incremental behavior', () => {
    const rule = new ProbingRule();
    let grid = GridData.create(4, 4).addRule(rule);
    const cache = new ValidationCache();
    for (let step = 0; step < 5; step++) {
      grid = paint(grid, step % 4, (step * 3) % 4, Color.Dark);
      validateGrid(grid, null, cache);
    }
    const fork = cache.clone();
    let branch = grid;
    for (let step = 0; step < 4; step++) {
      branch = paint(branch, (step + 2) % 4, step % 4, Color.Light);
      validateGrid(branch, null, fork);
      // Forked diffs must stay single-cell: the entry survived the clone.
      expect(rule.lastEntry?.diffs.length).toBe(6 + step);
      expect(rule.lastEntry?.diffs.at(-1)).toEqual([
        { x: (step + 2) % 4, y: step % 4 },
      ]);
    }
  });
});
