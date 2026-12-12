import { describe, expect, test } from 'bun:test';
import GridData from '../../src/data/grid.js';
import BanPatternRule from '../../src/data/rules/banPatternRule.js';
import WrapAroundRule from '../../src/data/rules/wrapAroundRule.js';
import validateGrid from '../../src/data/validation/validate.js';
import { ValidationCache } from '../../src/data/validation/validationCache.js';
import {
  Color,
  Position,
  RuleState,
  State,
  Wrapping,
} from '../../src/data/primitives.js';
import { rng, randomTileEdit } from './utils.js';

const patternRule = (rows: string[]): BanPatternRule =>
  new BanPatternRule(GridData.create(rows));

const samePositions = (
  a: readonly Position[],
  b: readonly Position[]
): boolean => {
  const key = (positions: readonly Position[]) =>
    [...positions]
      .map(p => `${p.x},${p.y}`)
      .sort()
      .join('|');
  return key(a) === key(b);
};

/**
 * Assert that the positions reported by an (incremental) error really form a
 * pattern violation on the grid, for non-wrapping placements.
 */
const expectRealViolation = (
  rule: BanPatternRule,
  grid: GridData,
  state: RuleState
): void => {
  expect(state.state).toBe(State.Error);
  if (state.state !== State.Error) return;
  const { positions } = state;
  expect(positions.length).toBeGreaterThan(0);
  const minX = Math.min(...positions.map(p => p.x));
  const minY = Math.min(...positions.map(p => p.y));
  const offsets = [...positions]
    .map(p => `${p.x - minX},${p.y - minY}`)
    .sort()
    .join('|');
  const matched = rule.cache.some(variant => {
    const key = [...variant.elements]
      .map(e => `${e.x},${e.y}`)
      .sort()
      .join('|');
    if (key !== offsets) return false;
    return variant.elements.every(e => {
      const tile = grid.tiles[minY + e.y]?.[minX + e.x];
      return tile !== undefined && tile.exists && tile.color === e.color;
    });
  });
  expect(matched).toBe(true);
};

describe('BanPatternRule: full validation', () => {
  test('an all-gray grid has no violations and is incomplete', () => {
    const rule = patternRule(['bw']);
    const grid = GridData.create(['nnn', 'nnn']).addRule(rule);
    expect(rule.validateGrid(grid).state).toBe(State.Incomplete);
  });

  test('a complete grid without the pattern is satisfied', () => {
    const rule = patternRule(['bw']);
    const grid = GridData.create(['www', 'www']).addRule(rule);
    expect(rule.validateGrid(grid).state).toBe(State.Satisfied);
  });

  test('detects a violation with exact positions', () => {
    const rule = patternRule(['bw']);
    const grid = GridData.create(['nnn', 'nbw', 'nnn']).addRule(rule);
    const state = rule.validateGrid(grid);
    expectRealViolation(rule, grid, state);
    if (state.state === State.Error) {
      expect(
        samePositions(state.positions, [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
        ])
      ).toBe(true);
    }
  });

  test('bans all symmetric variants (reflected and rotated)', () => {
    const rule = patternRule(['bw']);
    for (const rows of [
      ['wb'], // reflected horizontally
      ['b', 'w'], // rotated: b above w
      ['w', 'b'], // reflected and rotated
    ]) {
      const grid = GridData.create(rows).addRule(rule);
      expect(rule.validateGrid(grid).state, `grid ${rows.join('|')}`).toBe(
        State.Error
      );
    }
  });

  test('gray cells inside the pattern are wildcards', () => {
    const rule = patternRule(['bwn', 'nbw']);
    // The wildcards (2,0) and (0,1) are filled with colors the pattern never mentions.
    const grid = GridData.create(['bwb', 'bbw', 'www']).addRule(rule);
    const state = rule.validateGrid(grid);
    expect(state.state).toBe(State.Error);
    if (state.state === State.Error) {
      expect(
        samePositions(state.positions, [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 2, y: 1 },
        ])
      ).toBe(true);
    }
  });

  test('non-existent cells block a match', () => {
    const rule = patternRule(['bwn', 'nbw']);
    const matched = GridData.create(['bwn', 'nbw']).addRule(rule);
    expect(rule.validateGrid(matched).state).toBe(State.Error);
    const blocked = GridData.create(['b.n', 'nbw']).addRule(rule);
    expect(rule.validateGrid(blocked).state).toBe(State.Incomplete);
  });

  test('a pattern larger than the grid never matches', () => {
    const rule = patternRule(['bwb', 'wbw', 'bwb']);
    const grid = GridData.create(['wb', 'bw']).addRule(rule);
    expect(rule.validateGrid(grid).state).toBe(State.Satisfied);
  });

  test('a zero-sized grid is vacuously satisfied', () => {
    const rule = patternRule(['bw']);
    const grid = GridData.create(0, 0).addRule(rule);
    expect(rule.validateGrid(grid).state).toBe(State.Satisfied);
  });
});

describe('BanPatternRule: wrap-around', () => {
  const wrap = () => new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap);

  test('violations wrapping around the edge are detected', () => {
    const rule = patternRule(['bw']);
    // The only b/w adjacency is between (4,0) and (0,0).
    const grid = GridData.create(['wnbnb']).addRule(wrap()).addRule(rule);
    expect(rule.validateGrid(grid).state).toBe(State.Error);
    const noWrap = GridData.create(['wnbnb']).addRule(rule);
    expect(rule.validateGrid(noWrap).state).toBe(State.Incomplete);
  });

  test('placements that fold onto the same cell cannot match', () => {
    const rule = patternRule(['bw']);
    const grid = GridData.create(['b']).addRule(wrap()).addRule(rule);
    // Every two-cell placement maps both elements onto the single tile.
    expect(rule.validateGrid(grid).state).toBe(State.Satisfied);
  });
});

describe('BanPatternRule: incremental validation', () => {
  const banRules = [
    patternRule(['bw', 'wb']),
    patternRule(['bbb']),
    patternRule(['bwn', 'nbw']),
  ];

  test('matches full validation across random edits', () => {
    const rand = rng(3);
    let grid = GridData.create(8, 7);
    for (const rule of banRules) grid = grid.addRule(rule);
    const cache = new ValidationCache();
    let sawError = false;
    for (let step = 0; step < 250; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `step ${step}`
      ).toEqual(full.rules.map(state => state.state));
      expect(incremental.final).toBe(full.final);
      // Every incremental error must report a real violation.
      grid.rules.forEach((rule, i) => {
        if (
          rule instanceof BanPatternRule &&
          incremental.rules[i].state === State.Error
        ) {
          expectRealViolation(rule, grid, incremental.rules[i]);
        }
      });
      sawError ||= full.rules.some(state => state.state === State.Error);
    }
    // The fuzz must exercise both clean and violating grids.
    expect(sawError).toBe(true);
  });

  test('matches full validation across random edits with wrap-around', () => {
    const rand = rng(7);
    let grid = GridData.create(8, 7).addRule(
      new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap)
    );
    for (const rule of banRules) grid = grid.addRule(rule);
    const cache = new ValidationCache();
    for (let step = 0; step < 250; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `step ${step}`
      ).toEqual(full.rules.map(state => state.state));
    }
  });

  test('a single edit creates and removes a match', () => {
    const rule = patternRule(['bw']);
    let grid = GridData.create(['ww', 'ww']).addRule(rule);
    const cache = new ValidationCache();
    expect(validateGrid(grid, null, cache).rules[0].state).toBe(
      State.Satisfied
    );
    // Painting one cell dark creates a vertical w/b adjacency.
    grid = grid.withTiles(() =>
      grid.setTile(1, 1, t => t.withColor(Color.Dark))
    );
    expectRealViolation(rule, grid, validateGrid(grid, null, cache).rules[0]);
    // Painting it back removes it.
    grid = grid.withTiles(() =>
      grid.setTile(1, 1, t => t.withColor(Color.Light))
    );
    expect(validateGrid(grid, null, cache).rules[0].state).toBe(
      State.Satisfied
    );
  });

  test('repeated validation of unchanged grids is stable', () => {
    const rand = rng(5);
    let grid = GridData.create(6, 6);
    for (const rule of banRules) grid = grid.addRule(rule);
    const cache = new ValidationCache();
    grid = randomTileEdit(grid, rand);
    grid = randomTileEdit(grid, rand);
    const first = validateGrid(grid, null, cache);
    for (let i = 0; i < 3; i++) {
      const again = validateGrid(grid, null, cache);
      expect(again.rules.map(state => state.state)).toEqual(
        first.rules.map(state => state.state)
      );
      expect(again.final).toBe(first.final);
    }
  });

  test('structural changes invalidate the cached state', () => {
    const rand = rng(9);
    let grid = GridData.create(6, 6);
    for (const rule of banRules) grid = grid.addRule(rule);
    const cache = new ValidationCache();
    for (let step = 0; step < 30; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }

    // Resizing the grid must not corrupt subsequent incremental results.
    grid = grid.resize(8, 8);
    for (let step = 0; step < 30; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `resize step ${step}`
      ).toEqual(full.rules.map(state => state.state));
    }

    // Turning wrap-around on mid-timeline.
    const wrapRule = new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap);
    grid = grid.addRule(wrapRule);
    for (let step = 0; step < 30; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `wrap-on step ${step}`
      ).toEqual(full.rules.map(state => state.state));
    }

    // Turning it back off.
    grid = grid.removeRule(wrapRule);
    for (let step = 0; step < 30; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `wrap-off step ${step}`
      ).toEqual(full.rules.map(state => state.state));
    }
  });

  test('a rule joining an established timeline rebuilds from scratch', () => {
    const rand = rng(11);
    let grid = GridData.create(6, 6);
    grid = grid.addRule(banRules[0]);
    const cache = new ValidationCache();
    for (let step = 0; step < 40; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }
    grid = grid.addRule(banRules[2]);
    for (let step = 0; step < 60; step++) {
      grid = randomTileEdit(grid, rand);
      const full = validateGrid(grid, null);
      const incremental = validateGrid(grid, null, cache);
      expect(
        incremental.rules.map(state => state.state),
        `late rule step ${step}`
      ).toEqual(full.rules.map(state => state.state));
    }
  });

  test('cloned caches advance independently', () => {
    const rand = rng(13);
    let grid = GridData.create(7, 7);
    for (const rule of banRules) grid = grid.addRule(rule);
    const cache = new ValidationCache();
    for (let step = 0; step < 40; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }

    const fork = cache.clone();
    let main = grid;
    let side = grid;
    for (let step = 0; step < 60; step++) {
      main = randomTileEdit(main, rand);
      const incremental = validateGrid(main, null, cache);
      expect(incremental.rules.map(state => state.state)).toEqual(
        validateGrid(main, null).rules.map(state => state.state)
      );

      side = randomTileEdit(side, rand);
      const sideIncremental = validateGrid(side, null, fork);
      expect(sideIncremental.rules.map(state => state.state)).toEqual(
        validateGrid(side, null).rules.map(state => state.state)
      );
    }
  });
});
