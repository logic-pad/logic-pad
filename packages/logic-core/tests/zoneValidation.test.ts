import { describe, expect, test } from 'bun:test';
import { array, minBy } from '../src/data/dataHelper.js';
import GridData, { NEIGHBOR_OFFSETS } from '../src/data/grid.js';
import GridZones from '../src/data/gridZones.js';
import {
  Color,
  Position,
  RuleState,
  State,
  Wrapping,
} from '../src/data/primitives.js';
import ConnectZonesRule from '../src/data/rules/connectZonesRule.js';
import WrapAroundRule from '../src/data/rules/wrapAroundRule.js';

function referenceZones(
  grid: GridData,
  visited: boolean[][] = array(grid.width, grid.height, () => false)
) {
  const zones: Position[][] = [];
  while (true) {
    const seed = grid.find((tile, x, y) => tile.exists && !visited[y][x]);
    if (!seed) break;
    const zone: Position[] = [];
    const stack = [seed];
    while (stack.length) {
      const { x, y } = stack.pop()!;
      const current = grid.toArrayCoordinates(x, y);
      if (visited[current.y][current.x]) continue;
      visited[current.y][current.x] = true;
      zone.push(current);
      for (const offset of NEIGHBOR_OFFSETS) {
        const next = grid.toArrayCoordinates(x + offset.x, y + offset.y);
        const blocked = grid.zones.edges.some(edge => {
          const a = grid.toArrayCoordinates(edge.x1, edge.y1);
          const b = grid.toArrayCoordinates(edge.x2, edge.y2);
          return (
            (a.x === current.x &&
              a.y === current.y &&
              b.x === next.x &&
              b.y === next.y) ||
            (b.x === current.x &&
              b.y === current.y &&
              a.x === next.x &&
              a.y === next.y)
          );
        });
        if (!blocked && grid.getTile(next.x, next.y).exists) stack.push(next);
      }
    }
    zones.push(zone);
  }
  return zones;
}

function referenceConnectZones(grid: GridData, color: Color): RuleState {
  let complete = true;
  const zoneMap = array(grid.width, grid.height, () => 0);
  const visited = array(
    grid.width,
    grid.height,
    (x, y) => !grid.getTile(x, y).exists
  );
  const zones = referenceZones(grid);
  zones.forEach((zone, i) =>
    zone.forEach(({ x, y }) => {
      zoneMap[y][x] = i + 1;
      if (grid.getTile(x, y).color === Color.Gray) complete = false;
    })
  );
  for (let zone = 1; zone <= zones.length; zone++) {
    const islands: Position[][] = [];
    while (true) {
      const seed = grid.find(
        (tile, x, y) =>
          !visited[y][x] && zoneMap[y][x] === zone && tile.color === color
      );
      if (!seed) break;
      const positions: Position[] = [];
      grid.iterateArea(
        seed,
        (tile, x, y) => {
          if (tile.color !== color && tile.color !== Color.Gray) return false;
          const pos = grid.toArrayCoordinates(x, y);
          return zoneMap[pos.y][pos.x] === zone;
        },
        (tile, x, y) => {
          if (tile.color === Color.Gray) complete = false;
          positions.push({ x, y });
        },
        visited
      );
      islands.push(positions);
    }
    if (islands.length > 1) {
      return {
        state: State.Error,
        positions: minBy(islands, island => island.length)!,
      };
    }
  }
  return { state: complete ? State.Satisfied : State.Incomplete };
}

describe('zone validation', () => {
  test('matches the original traversal and rule across grid and wrap modes', () => {
    let seed = 0x12345678;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 0x100000000) * n);
    };
    const modes = [
      Wrapping.None,
      Wrapping.Wrap,
      Wrapping.WrapReverse,
      Wrapping.ReflectReverse,
    ];
    for (const horizontal of modes) {
      for (const vertical of modes) {
        for (let sample = 0; sample < 30; sample++) {
          const width = 1 + random(6);
          const height = 1 + random(6);
          const rows = Array.from({ length: height }, () =>
            Array.from({ length: width }, () => '.nwb'[random(4)]).join('')
          );
          const edges = Array.from({ length: 20 }, () => {
            const x = random(width + 2) - 1;
            const y = random(height + 2) - 1;
            return random(2)
              ? { x1: x, y1: y, x2: x + 1, y2: y }
              : { x1: x, y1: y, x2: x, y2: y + 1 };
          });
          const grid = GridData.create(rows)
            .withZones(new GridZones(edges))
            .addRule(new WrapAroundRule(horizontal, vertical));
          const visited = array(width, height, () => random(8) === 0);
          const expectedVisited = visited.map(row => [...row]);
          const expected = referenceZones(grid, expectedVisited);
          const actual = grid.reduceByZone(
            (zone, _tile, x, y) => [...zone, { x, y }],
            (): Position[] => [],
            visited
          );
          expect(actual).toEqual(expected);
          expect(visited).toEqual(expectedVisited);
          for (const color of [Color.Dark, Color.Light]) {
            expect(new ConnectZonesRule(color).validateGrid(grid)).toEqual(
              referenceConnectZones(grid, color)
            );
          }
        }
      }
    }
  });

  test('handles empty grids and zone changes', () => {
    const empty = GridData.create(0, 0);
    expect(
      empty.reduceByZone(
        n => n + 1,
        () => 0
      )
    ).toEqual([]);
    const grid = GridData.create(['www']);
    const separated = grid.withZones(
      new GridZones([{ x1: 0, y1: 0, x2: 1, y2: 0 }])
    );
    const count = (g: GridData) =>
      g.reduceByZone(
        n => n + 1,
        () => 0
      );
    expect(count(grid)).toEqual([3]);
    expect(count(separated)).toEqual([1, 2]);
    expect(count(grid)).toEqual([3]);
  });

  test('normalizes each boundary once rather than once per neighbor', () => {
    const edges = Array.from({ length: 396 }, (_, i) => ({
      x1: i % 69,
      y1: Math.floor(i / 69) * 10,
      x2: (i % 69) + 1,
      y2: Math.floor(i / 69) * 10,
    }));
    const grid = GridData.create(70, 70).withZones(new GridZones(edges));
    const original = grid.toArrayCoordinates.bind(grid);
    let calls = 0;
    grid.toArrayCoordinates = (x, y) => {
      calls++;
      return original(x, y);
    };
    expect(
      grid
        .reduceByZone(
          n => n + 1,
          () => 0
        )
        .reduce((a, b) => a + b, 0)
    ).toBe(4900);
    expect(calls).toBeLessThan(80000);
  });
});
