import { describe, expect, test } from 'bun:test';
import GridData from '../../src/data/grid.js';
import LetterSymbol from '../../src/data/symbols/letterSymbol.js';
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

const letter = (x: number, y: number, ch: string) => new LetterSymbol(x, y, ch);

describe('LetterSymbol', () => {
  test('same letter within one colored region is satisfied', () => {
    const grid = GridData.create(['bww', 'bbw', 'www'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 1, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Satisfied,
      State.Satisfied,
    ]);
  });

  test('same letter in different regions is an error', () => {
    const grid = GridData.create(['bwb'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(2, 0, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Error,
      State.Error,
    ]);
  });

  test('same letter on a gray cell inside the region stays incomplete', () => {
    const grid = GridData.create(['bn', 'nn'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 1, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Incomplete,
      State.Incomplete,
    ]);
  });

  test('same letter on the opposite color is an error', () => {
    const grid = GridData.create(['bw'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 0, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')![0]).toBe(
      State.Error
    );
  });

  test('different letters in one colored component are an error', () => {
    const grid = GridData.create(['bb'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 0, 'B'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Error,
      State.Error,
    ]);
  });

  test('different letters may share a region through gray cells', () => {
    const grid = GridData.create(['bnw'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 0, 'B'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Incomplete,
      State.Incomplete,
    ]);
  });

  test('a subtile placement touching conflicting colors is an error', () => {
    const grid = GridData.create(['wb']).addSymbol(letter(0.5, 0.5, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Error,
    ]);
  });

  test('a gray anchor constrains nothing', () => {
    const grid = GridData.create(['nn', 'nw'])
      .addSymbol(letter(0, 0, 'A'))
      .addSymbol(letter(1, 1, 'A'));
    expect(validateGrid(grid, null).symbols.get('letter')).toEqual([
      State.Incomplete,
      State.Incomplete,
    ]);
  });

  test('a moved symbol changes other letters without grid edits', () => {
    const a = letter(0, 0, 'A');
    const a2 = letter(3, 0, 'A');
    const grid = GridData.create(['bbwb']).addSymbol(a).addSymbol(a2);
    const cache = new ValidationCache();

    const initial = validateGrid(grid, null, cache);
    expect(initial.symbols.get('letter')).toEqual([State.Error, State.Error]);
    expectSameGridState(initial, validateGrid(grid, null), 'initial');

    // Moving a2 into a's region resolves both letters. a's region never changed
    // (no tile edits), so its cached floods must still observe the new position.
    const moved = grid.replaceSymbol(a2, a2.copyWith({ x: 1 }));
    const afterMove = validateGrid(moved, null, cache);
    expect(afterMove.symbols.get('letter')).toEqual([
      State.Satisfied,
      State.Satisfied,
    ]);
    expectSameGridState(afterMove, validateGrid(moved, null), 'after move');

    // Moving it back out breaks them again.
    const back = grid.replaceSymbol(a2, a2.copyWith({ x: 3 }));
    const afterBack = validateGrid(back, null, cache);
    expect(afterBack.symbols.get('letter')).toEqual([State.Error, State.Error]);
  });

  test('incremental validation matches full validation across random edits', () => {
    const rand = rng(101);
    let grid = GridData.create(
      Array.from({ length: 10 }, () =>
        Array.from({ length: 12 }, () => '.nwb'[Math.floor(rand() * 4)]).join(
          ''
        )
      )
    );
    for (let i = 0; i < 8; i++) {
      grid = grid.addSymbol(
        letter(
          Math.floor(rand() * 12),
          Math.floor(rand() * 10),
          'ABC'[Math.floor(rand() * 3)]
        )
      );
    }
    grid = grid.addSymbol(letter(5.5, 5.5, 'C'));
    const grids: GridData[] = [grid];
    for (let step = 0; step < 200; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'letters');
  });

  test('incremental validation matches full validation with wrap-around', () => {
    const rand = rng(103);
    let grid = GridData.create(
      Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    ).addRule(new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap));
    for (let i = 0; i < 6; i++) {
      grid = grid.addSymbol(
        letter(
          Math.floor(rand() * 8),
          Math.floor(rand() * 8),
          'AB'[Math.floor(rand() * 2)]
        )
      );
    }
    const grids: GridData[] = [grid];
    for (let step = 0; step < 200; step++) {
      grid = randomTileEdit(grid, rand);
      grids.push(grid);
    }
    expectIncrementalMatchesFull(grids, null, 'wrapped letters');
  });

  test('symbol additions and removals mid-timeline stay consistent', () => {
    const rand = rng(107);
    let grid = GridData.create(
      Array.from({ length: 8 }, () =>
        Array.from({ length: 8 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    ).addSymbol(letter(0, 0, 'A'));
    const cache = new ValidationCache();
    let nextLetter = 0;
    for (let step = 0; step < 120; step++) {
      grid = randomTileEdit(grid, rand);
      if (step % 10 === 0) {
        grid = grid.addSymbol(
          letter(
            Math.floor(rand() * 8),
            Math.floor(rand() * 8),
            'ABC'[nextLetter++ % 3]
          )
        );
      }
      if (step % 13 === 0) {
        const symbols = grid.symbols.get('letter')!;
        if (symbols.length > 1) grid = grid.removeSymbol(symbols[0]);
      }
      expectSameGridState(
        validateGrid(grid, null, cache),
        validateGrid(grid, null),
        `symbol churn ${step}`
      );
    }
  });

  test('unaffected letters are served from cached floods', () => {
    const a = letter(1, 2, 'A');
    const b = letter(4, 0, 'B');
    const d = letter(4, 3, 'D');
    const floodSeeds = new Map<string, number>();
    let current: GridData | null = null;
    const prototype = GridData.prototype as unknown as {
      iterateArea: (...args: unknown[]) => unknown;
    };
    const original = prototype.iterateArea;
    const spy = function (this: GridData, ...args: unknown[]): unknown {
      // Only count floods on the grid under validation; region-diff comparisons
      // also flood, but always seeded against the previous grid.
      if (this === current) {
        const position = args[0] as Position;
        const key = `${position.x},${position.y}`;
        floodSeeds.set(key, (floodSeeds.get(key) ?? 0) + 1);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    // Compare against a full validation with the spy disarmed, so the counts
    // only reflect the cached run under test.
    const uncached = (grid: GridData) => {
      prototype.iterateArea = original;
      try {
        return validateGrid(grid, null);
      } finally {
        prototype.iterateArea = spy;
      }
    };
    try {
      prototype.iterateArea = spy;
      let grid = GridData.create([
        'bbwwww',
        'bbwwww',
        'bbwwww',
        'nnwwbw',
        'nnwwww',
      ])
        .addSymbol(a)
        .addSymbol(b);
      grid = grid.addSymbol(d);

      const cache = new ValidationCache();
      current = grid;
      validateGrid(grid, null, cache);
      // First pass: every letter floods twice (region and component).
      expect(floodSeeds.get('1,2')).toBe(2);
      expect(floodSeeds.get('4,0')).toBe(2);
      expect(floodSeeds.get('4,3')).toBe(2);

      // (3,1) is light inside b's region only.
      let edited = grid.withTiles(() =>
        grid.setTile(3, 1, t => t.withColor(Color.Dark))
      );
      current = edited;
      expectSameGridState(
        validateGrid(edited, null, cache),
        uncached(edited),
        'edit in b region'
      );
      expect(floodSeeds.get('4,0')).toBe(4);
      expect(floodSeeds.get('1,2')).toBe(2);
      expect(floodSeeds.get('4,3')).toBe(2);

      // (0,4) is gray inside the blob shared by a and b; d stays isolated.
      edited = edited.withTiles(() =>
        edited.setTile(0, 4, t => t.withColor(Color.Light))
      );
      current = edited;
      expectSameGridState(
        validateGrid(edited, null, cache),
        uncached(edited),
        'edit in gray blob'
      );
      expect(floodSeeds.get('1,2')).toBe(4);
      expect(floodSeeds.get('4,0')).toBe(6);
      expect(floodSeeds.get('4,3')).toBe(2);
    } finally {
      prototype.iterateArea = original;
      current = null;
    }
  });

  test('clones keep cached floods while diverging', () => {
    const rand = rng(109);
    let grid = GridData.create(
      Array.from({ length: 9 }, () =>
        Array.from({ length: 9 }, () => 'nwb'[Math.floor(rand() * 3)]).join('')
      )
    );
    for (let i = 0; i < 6; i++) {
      grid = grid.addSymbol(
        letter(
          Math.floor(rand() * 9),
          Math.floor(rand() * 9),
          'AB'[Math.floor(rand() * 2)]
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
