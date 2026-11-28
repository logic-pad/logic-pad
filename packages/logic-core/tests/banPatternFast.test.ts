import { describe, expect, test } from 'bun:test';
import GridData from '../src/data/grid';
import BanPatternRule from '../src/data/rules/banPatternRule';
import WrapAroundRule from '../src/data/rules/wrapAroundRule';
import { Color, Wrapping } from '../src';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const colors = [Color.Gray, Color.Light, Color.Dark];

describe('BanPatternRule fast validation', () => {
  for (const wrap of [false, true]) {
    test(`matches full validation across random edits (wrap=${wrap})`, () => {
      const rand = rng(wrap ? 7 : 3);
      const patterns = [
        ['bw', 'wb'],
        ['bbb'],
        ['w', 'w', 'b'],
        ['bwn', 'nbw'],
      ].map(p => new BanPatternRule(GridData.create(p)));
      const mk = (w: number, h: number) =>
        GridData.create(w, h).withRules(rules =>
          wrap
            ? [...rules, new WrapAroundRule(Wrapping.Wrap, Wrapping.Wrap)]
            : rules
        );
      let grid = mk(7, 6);
      for (let step = 0; step < 400; step++) {
        const x = Math.floor(rand() * grid.width);
        const y = Math.floor(rand() * grid.height);
        const color = colors[Math.floor(rand() * 3)];
        grid = grid.withTiles(() =>
          grid.setTile(x, y, t => t.withColor(color))
        );
        for (const rule of patterns) {
          const fast = rule.fastValidateGrid(grid);
          const full = rule.validateGrid(grid);
          expect(fast.state).toBe(full.state);
        }
      }
    });
  }
});
