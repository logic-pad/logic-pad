import { expect } from 'bun:test';
import GridData from '../../src/data/grid.js';
import Rule from '../../src/data/rules/rule.js';
import validateGrid from '../../src/data/validation/validate.js';
import { ValidationCache } from '../../src/data/validation/validationCache.js';
import { Color, GridState, RuleState } from '../../src/data/primitives.js';

/**
 * Deterministic pseudo-random generator so every test run is reproducible.
 */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/**
 * Paint one random cell with a random color, mimicking an editing session.
 */
export function randomTileEdit(grid: GridData, rand: () => number): GridData {
  if (grid.width === 0 || grid.height === 0) return grid;
  const x = Math.floor(rand() * grid.width);
  const y = Math.floor(rand() * grid.height);
  const colors = [Color.Gray, Color.Light, Color.Dark];
  const color = colors[Math.floor(rand() * colors.length)];
  return grid.withTiles(() => grid.setTile(x, y, t => t.withColor(color)));
}

/**
 * Build a grid from row strings (see GridData.create) and attach rules.
 */
export function gridWithRules(
  rows: string[],
  rules: readonly Rule[]
): GridData {
  return rules.reduce(
    (grid, rule) => grid.addRule(rule),
    GridData.create(rows)
  );
}

export function expectSameGridState(
  actual: GridState,
  expected: GridState,
  context?: string
): void {
  expect(
    actual.rules.map(state => state.state),
    `rule states differ (${context})`
  ).toEqual(expected.rules.map(state => state.state));
  expect(
    [...actual.symbols.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    `symbol states differ (${context})`
  ).toEqual(
    [...expected.symbols.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  );
  expect(actual.final, `final state differs (${context})`).toBe(expected.final);
}

/**
 * The core harness for testing a rule/symbol's incremental validation support:
 * validates a sequence of grids twice — once fully, once through a reused
 * ValidationCache — and asserts the results agree at every step.
 *
 * Test authors should feed realistic edit sequences (see randomTileEdit), ideally
 * sequences that create, break and move rule violations.
 */
export function expectIncrementalMatchesFull(
  grids: Iterable<GridData>,
  solution: GridData | null = null,
  context = 'incremental validation'
): void {
  const cache = new ValidationCache();
  let step = 0;
  for (const grid of grids) {
    const expected = validateGrid(grid, solution);
    const actual = validateGrid(grid, solution, cache);
    expectSameGridState(actual, expected, `${context} at step ${step}`);
    step++;
  }
}

/**
 * Look up the reported state of one rule attached to the grid.
 */
export function ruleState(
  grid: GridData,
  state: GridState,
  rule: Rule
): RuleState {
  const index = grid.rules.indexOf(rule);
  expect(index, 'rule must be attached to the grid').toBeGreaterThanOrEqual(0);
  return state.rules[index];
}
