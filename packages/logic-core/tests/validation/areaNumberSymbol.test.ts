import { describe, expect, test } from 'bun:test';
import GridData from '../../src/data/grid.js';
import AreaNumberSymbol from '../../src/data/symbols/areaNumberSymbol.js';
import WrapAroundRule from '../../src/data/rules/wrapAroundRule.js';
import validateGrid from '../../src/data/validation/validate.js';
import { ValidationCache } from '../../src/data/validation/validationCache.js';
import { Color, Position, State, Wrapping } from '../../src/data/primitives.js';
import {
  expectIncrementalMatchesFull,
  expectSameGridState,
  randomTileEdit,
  rng,
} from './utils.js';

describe('AreaNumberSymbol', () => {
  test('counts region sizes on the example grid', () => {
    const grid = GridData.create(['wbbbb', 'wbbwb', 'bbwwb', 'bbbbb'])
      .addSymbol(new AreaNumberSymbol(2, 2, 3))
      .addSymbol(new AreaNumberSymbol(0, 1, 2));
    const state = validateGrid(grid, null);
    expect(state.symbols.get('number')).toEqual([
      State.Satisfied,
      State.Satisfied,
    ]);
    expect(state.final).toBe(State.Satisfied);
  });

  test('a wrong number is an error, an incomplete region is incomplete', () => {
    const grid = GridData.create(['wbb', 'wbb', 'bbb']).addSymbol(
      new AreaNumberSymbol(0, 0, 9)
    );
    const wrong = validateGrid(grid, null);
    expect(wrong.symbols.get('number')).toEqual([State.Error]);

    const open = GridData.create(['wnn', 'wbb', 'bbb']).addSymbol(
      new AreaNumberSymbol(0, 0, 2)
    );
    const incomplete = validateGrid(open, null);
    expect(incomplete.symbols.get('number')).toEqual([State.Incomplete]);
  });

  test('symbols on gray cells stay incomplete until the region forms', () => {
    const symbol = new AreaNumberSymbol(1, 1, 3);
    const gray = GridData.create(['nnn', 'nnn', 'nnn']).addSymbol(symbol);
    expect(validateGrid(gray, null).symbols.get('number')).toEqual([
      State.Incomplete,
    ]);
    // One dark cell: completed=1 but gray surroundings keep possible above 3.
    const partial = GridData.create(['nnn', 'nbw', 'nnn']).addSymbol(symbol);
    expect(validateGrid(partial, null).symbols.get('number')).toEqual([
      State.Incomplete,
    ]);
    // Fully resolved region of exactly 3 dark tiles.
    const done = GridData.create(['wbw', 'bbw', 'www']).addSymbol(symbol);
    expect(validateGrid(done, null).symbols.get('number')).toEqual([
      State.Satisfied,
    ]);
  });

  test('incremental validation matches full validation across random edits', () => {
    const rand = rng(17);
    let grid = GridData.create(
      Array.from({ length: 10 }, () =>
        Array.from({ length: 10 }, () => '.nwb'[Math.floor(rand() * 4)]).join(
          ''
        )
      )
    );
    for (let i = 0; i < 12; i++) {
      grid = grid.addSymbol(
        new AreaNumberSymbol(
          Math.floor(rand() * 10),
          Math.floor(rand() * 10),
          1 + Math.floor(rand() * 12)
        )
      );
    }
    // Fractional anchors exercise subtile placement.
    grid = grid.addSymbol(new AreaNumberSymbol(3.5, 4.5, 6));

    const grids: GridData[] = [grid];
    for (let step = 0; step < 150; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'area numbers');
  });

  test('incremental validation matches full validation with wrap-around', () => {
    const rand = rng(23);
    let grid = GridData.create(
      Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    ).addRule(new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap));
    for (let i = 0; i < 10; i++) {
      grid = grid.addSymbol(
        new AreaNumberSymbol(
          Math.floor(rand() * 8),
          Math.floor(rand() * 8),
          1 + Math.floor(rand() * 10)
        )
      );
    }
    const grids: GridData[] = [grid];
    for (let step = 0; step < 150; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'wrapped area numbers');
  });

  test('incremental validation matches full validation with reflect wrapping', () => {
    const rand = rng(41);
    let grid = GridData.create(
      Array.from({ length: 7 }, () =>
        Array.from({ length: 7 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    ).addRule(new WrapAroundRule(Wrapping.ReflectReverse, Wrapping.Wrap));
    for (let i = 0; i < 8; i++) {
      grid = grid.addSymbol(
        new AreaNumberSymbol(
          Math.floor(rand() * 7),
          Math.floor(rand() * 7),
          1 + Math.floor(rand() * 8)
        )
      );
    }
    const grids: GridData[] = [grid];
    for (let step = 0; step < 200; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'reflected area numbers');
  });

  test('structural changes invalidate the region diff', () => {
    const rand = rng(29);
    const cache = new ValidationCache();
    let grid = GridData.create(['bbll', 'bbll', 'bbln', 'llnn']).addSymbol(
      new AreaNumberSymbol(0, 0, 5)
    );
    grid = grid.addSymbol(new AreaNumberSymbol(2, 0, 6));
    for (const step of [grid, randomTileEdit(grid, rand)]) {
      expectSameGridState(
        validateGrid(step, null, cache),
        validateGrid(step, null),
        'pre-structural'
      );
      grid = step;
    }
    const resized = grid.resize(6, 5);
    expectSameGridState(
      validateGrid(resized, null, cache),
      validateGrid(resized, null),
      'after resize'
    );
    const wrapped = resized.addRule(
      new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap)
    );
    expectSameGridState(
      validateGrid(wrapped, null, cache),
      validateGrid(wrapped, null),
      'after wrap-on'
    );
    const unwrapped = wrapped.withRules(rules =>
      rules.filter(rule => !(rule instanceof WrapAroundRule))
    );
    expectSameGridState(
      validateGrid(unwrapped, null, cache),
      validateGrid(unwrapped, null),
      'after wrap-off'
    );
  });

  test('a symbol joining mid-timeline recounts from scratch', () => {
    const rand = rng(31);
    let grid = GridData.create(['bbll', 'bbll', 'bbll', 'nnnn']);
    const cache = new ValidationCache();
    for (let step = 0; step < 20; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }
    grid = grid.addSymbol(new AreaNumberSymbol(0, 0, 6));
    for (let step = 0; step < 40; step++) {
      grid = randomTileEdit(grid, rand);
      expectSameGridState(
        validateGrid(grid, null, cache),
        validateGrid(grid, null),
        `late symbol ${step}`
      );
    }
  });

  test('unchanged regions are served from cache', () => {
    // Light occupies the top two rows, dark the rest: an interior dark edit
    // cannot reach the light region, whose flood has no gray border cells.
    const inDark = new AreaNumberSymbol(1, 4, 16);
    const inLight = new AreaNumberSymbol(1, 1, 8);
    // Floods seeded exactly at (1,1) only occur when the inLight symbol
    // recomputes: region-diff labeling always anchors its light flood at the
    // first scan-order light cell (0,0), never (1,1).
    let lightRecomputes = 0;
    const prototype = GridData.prototype as unknown as {
      iterateArea: (...args: unknown[]) => unknown;
    };
    const original = prototype.iterateArea;
    const spy = function (this: GridData, ...args: unknown[]): unknown {
      const position = args[0] as Position;
      if (position.x === 1 && position.y === 1) lightRecomputes++;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    // Full (uncached) validations recompute too; run them uncounted so the
    // counter only measures the cached validations under test.
    const validateFull = (g: GridData) => {
      prototype.iterateArea = original;
      try {
        return validateGrid(g, null);
      } finally {
        prototype.iterateArea = spy;
      }
    };
    try {
      prototype.iterateArea = spy;
      let grid = GridData.create([
        'llll',
        'llll',
        'bbbb',
        'bbbb',
        'bbbb',
        'bbbb',
      ]).addSymbol(inDark);
      grid = grid.addSymbol(inLight);

      const cache = new ValidationCache();
      validateGrid(grid, null, cache);
      expect(lightRecomputes).toBe(2); // first pass: no previous grid yet

      // Editing an interior dark cell leaves the light region untouched.
      let edited = grid.withTiles(() =>
        grid.setTile(2, 4, t => t.withColor(Color.Gray))
      );
      expectSameGridState(
        validateGrid(edited, null, cache),
        validateFull(edited),
        'dark interior edit'
      );
      expect(lightRecomputes).toBe(2);

      // Painting a light cell gray changes the light region: recount.
      edited = edited.withTiles(() =>
        edited.setTile(0, 0, t => t.withColor(Color.Gray))
      );
      expectSameGridState(
        validateGrid(edited, null, cache),
        validateFull(edited),
        'light region edit'
      );
      expect(lightRecomputes).toBe(4);
    } finally {
      prototype.iterateArea = original;
    }
  });

  test('clones keep cached counts while diverging', () => {
    const rand = rng(37);
    let grid = GridData.create(['bbll', 'bbll', 'bbll', 'llll']).addSymbol(
      new AreaNumberSymbol(0, 0, 4)
    );
    grid = grid.addSymbol(new AreaNumberSymbol(2, 0, 4));
    const cache = new ValidationCache();
    for (let step = 0; step < 10; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }
    const fork = cache.clone();
    let main = grid;
    let side = grid;
    for (let step = 0; step < 30; step++) {
      main = randomTileEdit(main, rand);
      expectSameGridState(
        validateGrid(main, null, cache),
        validateGrid(main, null),
        `clone main ${step}`
      );
      side = randomTileEdit(side, rand);
      expectSameGridState(
        validateGrid(side, null, fork),
        validateGrid(side, null),
        `clone side ${step}`
      );
    }
  });
});
