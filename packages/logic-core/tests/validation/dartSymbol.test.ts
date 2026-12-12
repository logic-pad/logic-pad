import { describe, expect, test } from 'bun:test';
import GridData from '../../src/data/grid.js';
import DartSymbol from '../../src/data/symbols/dartSymbol.js';
import WrapAroundRule from '../../src/data/rules/wrapAroundRule.js';
import validateGrid from '../../src/data/validation/validate.js';
import { ValidationCache } from '../../src/data/validation/validationCache.js';
import {
  Color,
  Orientation,
  State,
  Wrapping,
} from '../../src/data/primitives.js';
import {
  expectIncrementalMatchesFull,
  expectSameGridState,
  randomTileEdit,
  rng,
} from './utils.js';

const dart = (x: number, y: number, number: number, orientation: Orientation) =>
  new DartSymbol(x, y, number, orientation);

const ALL_ORIENTATIONS = [
  Orientation.Up,
  Orientation.Down,
  Orientation.Left,
  Orientation.Right,
];

describe('DartSymbol', () => {
  test('counts opposite-colored cells along the ray', () => {
    const grid = GridData.create(['wbbbw']).addSymbol(
      dart(0, 0, 3, Orientation.Right)
    );
    expect(validateGrid(grid, null).symbols.get('dart')).toEqual([
      State.Satisfied,
    ]);
    const tooMany = GridData.create(['wbbbw']).addSymbol(
      dart(0, 0, 2, Orientation.Right)
    );
    expect(validateGrid(tooMany, null).symbols.get('dart')).toEqual([
      State.Error,
    ]);
  });

  test('all four orientations scan their line', () => {
    const cases: [Orientation, string[], number, number][] = [
      [Orientation.Right, ['bww'], 0, 0],
      [Orientation.Left, ['wwb'], 2, 0],
      [Orientation.Down, ['b', 'w', 'w'], 0, 0],
      [Orientation.Up, ['w', 'w', 'b'], 0, 2],
    ];
    for (const [orientation, rows, x, y] of cases) {
      const grid = GridData.create(rows).addSymbol(dart(x, y, 2, orientation));
      expect(
        validateGrid(grid, null).symbols.get('dart'),
        `${orientation} orientation`
      ).toEqual([State.Satisfied]);
    }
  });

  test('gray cells on the ray leave the dart incomplete', () => {
    const grid = GridData.create(['bwn']).addSymbol(
      dart(0, 0, 2, Orientation.Right)
    );
    expect(validateGrid(grid, null).symbols.get('dart')).toEqual([
      State.Incomplete,
    ]);
  });

  test('a gray anchor yields unbounded counts', () => {
    const grid = GridData.create(['nb', 'nb']).addSymbol(
      dart(0, 0, 1, Orientation.Down)
    );
    expect(validateGrid(grid, null).symbols.get('dart')).toEqual([
      State.Incomplete,
    ]);
  });

  test('the ray passes through non-existent cells', () => {
    const grid = GridData.create(['b.w']).addSymbol(
      dart(0, 0, 1, Orientation.Right)
    );
    expect(validateGrid(grid, null).symbols.get('dart')).toEqual([
      State.Satisfied,
    ]);
  });

  test('wrap-around extends the ray around the torus', () => {
    const rows = ['w', 'b', 'w'];
    const plain = GridData.create(rows).addSymbol(
      dart(0, 1, 1, Orientation.Down)
    );
    expect(validateGrid(plain, null).symbols.get('dart')).toEqual([
      State.Satisfied,
    ]);
    const wrapped = GridData.create(rows)
      .addRule(new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap))
      .addSymbol(dart(0, 1, 2, Orientation.Down));
    expect(validateGrid(wrapped, null).symbols.get('dart')).toEqual([
      State.Satisfied,
    ]);
    const wrappedTooMany = GridData.create(rows)
      .addRule(new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap))
      .addSymbol(dart(0, 1, 1, Orientation.Down));
    expect(validateGrid(wrappedTooMany, null).symbols.get('dart')).toEqual([
      State.Error,
    ]);
  });

  test('incremental validation matches full validation across random edits', () => {
    const rand = rng(211);
    let grid = GridData.create(
      Array.from({ length: 10 }, () =>
        Array.from({ length: 10 }, () => '.nwb'[Math.floor(rand() * 4)]).join(
          ''
        )
      )
    );
    for (const orientation of ALL_ORIENTATIONS) {
      for (let i = 0; i < 3; i++) {
        grid = grid.addSymbol(
          dart(
            Math.floor(rand() * 10),
            Math.floor(rand() * 10),
            Math.floor(rand() * 6),
            orientation
          )
        );
      }
    }
    const grids: GridData[] = [grid];
    for (let step = 0; step < 200; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'darts');
  });

  test('incremental validation matches full validation with wrap-around', () => {
    const rand = rng(223);
    let grid = GridData.create(
      Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    ).addRule(new WrapAroundRule(Wrapping.Wrap, Wrapping.WrapReverse));
    for (let i = 0; i < 8; i++) {
      grid = grid.addSymbol(
        dart(
          Math.floor(rand() * 8),
          Math.floor(rand() * 8),
          Math.floor(rand() * 9),
          ALL_ORIENTATIONS[Math.floor(rand() * 4)]
        )
      );
    }
    const grids: GridData[] = [grid];
    for (let step = 0; step < 200; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'wrapped darts');
  });

  test('toggling wrap-around rebuilds the ray', () => {
    const rand = rng(227);
    const grid = GridData.create(['wwbw', 'bwww', 'wwbw', 'wwwb']).addSymbol(
      dart(1, 0, 2, Orientation.Down)
    );
    const cache = new ValidationCache();
    validateGrid(grid, null, cache);
    const wrapped = grid.addRule(
      new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap)
    );
    expectSameGridState(
      validateGrid(wrapped, null, cache),
      validateGrid(wrapped, null),
      'wrap on'
    );
    let next = wrapped;
    for (let step = 0; step < 30; step++) {
      next = randomTileEdit(next, rand);
      expectSameGridState(
        validateGrid(next, null, cache),
        validateGrid(next, null),
        `wrapped step ${step}`
      );
    }
  });

  test('rays off-screen from the edit are served from cache', () => {
    const d = dart(0, 0, 2, Orientation.Right);
    let current: GridData | null = null;
    let rayScans = 0;
    const prototype = GridData.prototype as unknown as {
      iterateDirectionAll: (...args: unknown[]) => unknown;
    };
    const original = prototype.iterateDirectionAll;
    const spy = function (this: GridData, ...args: unknown[]): unknown {
      const position = args[0] as { x: number; y: number };
      if (this === current && position.x === 0 && position.y === 0) rayScans++;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    // Compare against a full validation with the spy disarmed.
    const uncached = (grid: GridData) => {
      prototype.iterateDirectionAll = original;
      try {
        return validateGrid(grid, null);
      } finally {
        prototype.iterateDirectionAll = spy;
      }
    };
    try {
      prototype.iterateDirectionAll = spy;
      // The dart looks right along row 0: dark cells at (2,0) and (5,0) give
      // exactly its clue of 2.
      const grid = GridData.create(['wwbwwb', 'wwwwww', 'wwwwww']).addSymbol(d);
      current = grid;

      const cache = new ValidationCache();
      expect(validateGrid(grid, null, cache).symbols.get('dart')).toEqual([
        State.Satisfied,
      ]);
      expect(rayScans).toBe(1);

      // (3,2) is below the ray: counts come from the cache.
      let edited = grid.withTiles(() =>
        grid.setTile(3, 2, t => t.withColor(Color.Dark))
      );
      current = edited;
      const offRay = validateGrid(edited, null, cache);
      expect(offRay.symbols.get('dart')).toEqual([State.Satisfied]);
      expectSameGridState(offRay, uncached(edited), 'off-ray edit');
      expect(rayScans).toBe(1);

      // (4,0) lies on the ray: recount, and the clue is now overfulfilled.
      edited = edited.withTiles(() =>
        edited.setTile(4, 0, t => t.withColor(Color.Dark))
      );
      current = edited;
      const onRay = validateGrid(edited, null, cache);
      expect(onRay.symbols.get('dart')).toEqual([State.Error]);
      expectSameGridState(onRay, uncached(edited), 'on-ray edit');
      expect(rayScans).toBe(2);

      // Painting the anchor gray: the early return must beat the cache.
      edited = edited.withTiles(() =>
        edited.setTile(0, 0, t => t.withColor(Color.Gray))
      );
      current = edited;
      const grayed = validateGrid(edited, null, cache);
      expect(grayed.symbols.get('dart')).toEqual([State.Incomplete]);
      expectSameGridState(grayed, uncached(edited), 'gray anchor');
      expect(rayScans).toBe(2);

      // Restoring the anchor recounts: the anchor cell is part of its own ray.
      edited = edited.withTiles(() =>
        edited.setTile(0, 0, t => t.withColor(Color.Light))
      );
      current = edited;
      const restored = validateGrid(edited, null, cache);
      expectSameGridState(restored, uncached(edited), 'anchor restored');
      expect(rayScans).toBe(3);
    } finally {
      prototype.iterateDirectionAll = original;
      current = null;
    }
  });

  test('clones keep cached rays while diverging', () => {
    const rand = rng(229);
    let grid = GridData.create(
      Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    );
    for (let i = 0; i < 6; i++) {
      grid = grid.addSymbol(
        dart(
          Math.floor(rand() * 8),
          Math.floor(rand() * 8),
          Math.floor(rand() * 8),
          ALL_ORIENTATIONS[Math.floor(rand() * 4)]
        )
      );
    }
    const cache = new ValidationCache();
    for (let step = 0; step < 20; step++) {
      grid = randomTileEdit(grid, rand);
      validateGrid(grid, null, cache);
    }
    const fork = cache.clone();
    let main = grid;
    let side = grid;
    for (let step = 0; step < 40; step++) {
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
