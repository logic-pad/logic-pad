import { Color } from '../primitives.js';
import type { GridState } from '../primitives.js';
import TileData from '../tile.js';
import type GridData from '../grid.js';

/**
 * The solution accompanying a patch request: either it is unchanged and the worker
 * should reuse its last solution, or it is provided fresh (serialized, or null).
 */
export type PatchSolution =
  | { kind: 'same' }
  | { kind: 'new'; grid: string | null };

/**
 * Messages sent to the validation worker.
 *
 * `patch` requests carry only the tiles that changed by reference since the grid the
 * worker last validated, assuming every other part of the grid (rules, symbols,
 * connections, zones, size) is unchanged.
 */
export type ValidationRequest =
  | {
      kind: 'full';
      grid: string;
      solution: string | null;
    }
  | {
      kind: 'patch';
      cells: number[];
      solution: PatchSolution;
    };

/**
 * Messages sent back from the validation worker. `ms` is the time spent validating.
 */
export type ValidationResponse = { state: GridState } | { error: string };

// Tile flags: bit 0 = exists, bit 1 = fixed, bits 2+ = color index.
const TILE_COLORS: readonly Color[] = [Color.Dark, Color.Light, Color.Gray];

function colorIndex(color: Color): number {
  return color === Color.Dark ? 0 : color === Color.Light ? 1 : 2;
}

export function encodeTile(tile: TileData): number {
  return (
    (tile.exists ? 1 : 0) | (tile.fixed ? 2 : 0) | (colorIndex(tile.color) << 2)
  );
}

export function decodeTile(code: number): TileData {
  return new TileData(
    (code & 1) !== 0,
    (code & 2) !== 0,
    TILE_COLORS[code >> 2]
  );
}

/**
 * Whether `grid` only differs from the last grid in tile
 * instances only, allowing a patch instead of a full serialization.
 */
export function canPatch(last: GridData | undefined, grid: GridData): boolean {
  if (!last) return false;
  if (grid.width !== last.width || grid.height !== last.height) return false;
  if (grid.connections !== last.connections) return false;
  if (grid.zones !== last.zones) return false;
  if (grid.rules.length !== last.rules.length) return false;
  for (let i = 0; i < grid.rules.length; i++) {
    if (grid.rules[i] !== last.rules[i]) return false;
  }
  if (grid.symbols.size !== last.symbols.size) return false;
  for (const [id, symbols] of grid.symbols) {
    const prevSymbols = last.symbols.get(id);
    if (!prevSymbols || prevSymbols.length !== symbols.length) return false;
    for (let i = 0; i < symbols.length; i++) {
      if (prevSymbols[i] !== symbols[i]) return false;
    }
  }
  return true;
}

/**
 * The cells of `grid` whose tile instance differs from `last`, encoded as a flat
 * array of `[index, tileCode, ...]` pairs. Requires equal dimensions.
 */
export function diffTiles(last: GridData, grid: GridData): number[] {
  const cells: number[] = [];
  const { width } = grid;
  for (let y = 0; y < grid.height; y++) {
    const row = grid.tiles[y];
    const prevRow = last.tiles[y];
    for (let x = 0; x < width; x++) {
      if (row[x] === prevRow[x]) continue;
      if (
        row[x].exists === prevRow[x].exists &&
        row[x].fixed === prevRow[x].fixed &&
        row[x].color === prevRow[x].color
      )
        continue;
      cells.push(y * width + x, encodeTile(row[x]));
    }
  }
  return cells;
}
