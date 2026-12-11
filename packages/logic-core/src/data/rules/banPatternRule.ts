import { AnyConfig, ConfigType } from '../config.js';
import GridData from '../grid.js';
import { array } from '../dataHelper.js';
import { Color, RuleState, State, Position } from '../primitives.js';
import {
  Shape,
  ShapeElement,
  getShapeVariants,
  sanitizePatternGrid,
  tilesToShape,
} from '../shapes.js';
import TileData from '../tile.js';
import Rule, { SearchVariant } from './rule.js';
import type {
  ValidationCache,
  ValidationEntry,
} from '../validation/validationCache.js';

interface WrapPlacement {
  cells: Position[];
  cellIdx: number[];
  codes: number[];
}

/**
 * Incremental validation state of a single BanPatternRule instance.
 */
class BanPatternState implements ValidationEntry {
  private static codesCache = new WeakMap<
    readonly (readonly TileData[])[],
    Uint8Array
  >();

  // Color codes of the grid from the previous pass.
  public snapshot: Uint8Array | null = null;
  public snapshotWidth = -1;
  public snapshotHeight = -1;
  public snapshotWrap: unknown = null;
  // Every currently matching placement, keyed by an internal id whose meaning is
  // per-mode (variant + position when not wrapping, placement index when wrapping).
  public matches = new Map<number, Position[]>();
  // Wrap-around mode only: all possible placements and the reverse index cell -> placements,
  // bucketed by the color code a placement element requires at that cell.
  public wrapPlacements: WrapPlacement[] = [];
  public wrapIndex: number[][][] = [];

  public clone(): BanPatternState {
    const copy = new BanPatternState();
    // The snapshot and the wrap placements are treated as immutable and can be shared;
    // the matches map is mutated during incremental updates and must be copied.
    copy.snapshot = this.snapshot;
    copy.snapshotWidth = this.snapshotWidth;
    copy.snapshotHeight = this.snapshotHeight;
    copy.snapshotWrap = this.snapshotWrap;
    copy.matches = new Map(this.matches);
    copy.wrapPlacements = this.wrapPlacements;
    copy.wrapIndex = this.wrapIndex;
    return copy;
  }

  // 0: missing, 1: gray, 2: light, 3: dark
  public static colorCode(color: Color): number {
    return color === Color.Dark ? 3 : color === Color.Light ? 2 : 1;
  }

  public static tileCode(tile: TileData): number {
    return tile.exists ? BanPatternState.colorCode(tile.color) : 0;
  }

  public static getCodes(grid: GridData): Uint8Array {
    let codes = BanPatternState.codesCache.get(grid.tiles);
    if (!codes) {
      const { width, height } = grid;
      codes = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        const row = grid.tiles[y];
        for (let x = 0; x < width; x++) {
          codes[y * width + x] = BanPatternState.tileCode(row[x]);
        }
      }
      BanPatternState.codesCache.set(grid.tiles, codes);
    }
    return codes;
  }
}

export default class BanPatternRule extends Rule {
  public readonly title = 'Ban Pattern';

  private static readonly EXAMPLE_GRID = Object.freeze(
    GridData.create(['nnnnn', 'nnnnn', 'wwwwn', 'nnnnn', 'nnnnn'])
  );

  private static readonly CONFIGS: readonly AnyConfig[] = Object.freeze([
    {
      type: ConfigType.Shape,
      default: BanPatternRule.EXAMPLE_GRID,
      resizable: true,
      field: 'pattern',
      description: 'Pattern',
      explanation:
        'The pattern to be banned. Can be a mix of dark and light tiles.',
      configurable: true,
    },
  ]);

  private static readonly SEARCH_VARIANTS = [
    new BanPatternRule(BanPatternRule.EXAMPLE_GRID).searchVariant(),
  ];

  public readonly pattern: GridData;
  public readonly cache: Shape[];
  // For each variant in `cache`, its elements split by color
  private readonly byColor: Record<Color, ShapeElement[]>[];

  /**
   * **Don't make this pattern**
   *
   * @param pattern - GridData representing the banned pattern. Only non-gray tiles are considered.
   */
  public constructor(pattern: GridData) {
    super();
    this.pattern = sanitizePatternGrid(pattern);
    this.cache = getShapeVariants(tilesToShape(this.pattern.tiles));
    this.byColor = this.cache.map(shape => {
      const split: Record<Color, ShapeElement[]> = {
        [Color.Dark]: [],
        [Color.Light]: [],
        [Color.Gray]: [],
      };
      for (const el of shape.elements) split[el.color].push(el);
      return split;
    });
  }

  public get id(): string {
    return `ban_pattern`;
  }

  public get explanation(): string {
    return `Don't make this pattern`;
  }

  public get configs(): readonly AnyConfig[] | null {
    return BanPatternRule.CONFIGS;
  }

  public createExampleGrid(): GridData {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    this.pattern.forEach((tile, x, y) => {
      if (tile.color !== Color.Gray && tile.exists) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    });
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return GridData.create(0, 0);
    }
    const tiles = array(width, height, (x, y) => {
      const tile = this.pattern.getTile(x + minX, y + minY);
      if (!tile.exists || tile.color !== Color.Gray) return tile;
      return tile.withExists(false);
    });
    return GridData.create(width, height, tiles);
  }

  public get searchVariants(): SearchVariant[] {
    return BanPatternRule.SEARCH_VARIANTS;
  }

  public validateGrid(grid: GridData, cache?: ValidationCache): RuleState {
    if (!cache) return this.fullValidate(grid);
    const state = cache.getOrCreateEntry(this, () => new BanPatternState());
    const changed = this.syncSnapshot(state, grid, cache);
    return grid.wrapAround.value
      ? this.fastValidateWrap(state, grid, changed)
      : this.fastValidateNoWrap(state, grid, changed);
  }

  private fullValidate(grid: GridData): RuleState {
    for (const pattern of this.cache) {
      let startX, startY, endX, endY;
      if (grid.wrapAround.value) {
        startX = -pattern.width;
        startY = -pattern.height;
        endX = grid.width - 1;
        endY = grid.height - 1;
      } else {
        startX = 0;
        startY = 0;
        endX = grid.width - pattern.width;
        endY = grid.height - pattern.height;
      }
      for (let y = startY; y <= endY; y++) {
        for (let x = startX; x <= endX; x++) {
          let match = true;
          const visited: Position[] = [];
          for (const tile of pattern.elements) {
            const pos = grid.toArrayCoordinates(x + tile.x, y + tile.y);
            if (
              grid.wrapAround.value && // optimization: no need to check visited if wrapAround is disabled
              visited.some(p => p.x === pos.x && p.y === pos.y)
            ) {
              match = false;
              break;
            }
            visited.push(pos);
            const t = grid.getTile(x + tile.x, y + tile.y);
            if (!t.exists || t.color !== tile.color) {
              match = false;
              break;
            }
          }
          if (match) {
            return {
              state: State.Error,
              positions: pattern.elements.map(tile =>
                grid.toArrayCoordinates(x + tile.x, y + tile.y)
              ),
            };
          }
        }
      }
    }
    return {
      state: grid.isComplete.value ? State.Satisfied : State.Incomplete,
    };
  }

  /**
   * Advance the color code snapshot to the current grid and return the tiles that
   * changed since the previous pass, or null if the cached state is unusable and a
   * full rescan is required.
   */
  private syncSnapshot(
    state: BanPatternState,
    grid: GridData,
    cache: ValidationCache
  ): readonly Position[] | null {
    const wrap = grid.wrapAround.value ?? null;
    const reusable =
      state.snapshot !== null &&
      state.snapshotWidth === grid.width &&
      state.snapshotHeight === grid.height &&
      state.snapshotWrap === wrap;
    const changed = reusable ? cache.changedTiles.value : null;
    state.snapshot = BanPatternState.getCodes(grid);
    state.snapshotWidth = grid.width;
    state.snapshotHeight = grid.height;
    state.snapshotWrap = wrap;
    return changed;
  }

  private placementKey(
    v: number,
    x: number,
    y: number,
    grid: GridData
  ): number {
    return (v * grid.height + y) * grid.width + x;
  }

  private result(state: BanPatternState, grid: GridData): RuleState {
    const first = state.matches.values().next();
    if (!first.done) {
      return { state: State.Error, positions: first.value };
    }
    return {
      state: grid.isComplete.value ? State.Satisfied : State.Incomplete,
    };
  }

  private matchesAt(grid: GridData, pattern: Shape, x: number, y: number) {
    for (const el of pattern.elements) {
      const t = grid.tiles[y + el.y][x + el.x];
      if (!t.exists || t.color !== el.color) return false;
    }
    return true;
  }

  /**
   * Incremental validation without wrap-around. The first call (or a call after the
   * grid size / wrap-around changed) scans the whole grid and remembers every match.
   * Later calls only re-examine placements around the tiles that changed.
   */
  private fastValidateNoWrap(
    state: BanPatternState,
    grid: GridData,
    changed: readonly Position[] | null
  ): RuleState {
    const width = grid.width;
    if (changed === null) {
      state.matches.clear();
      this.cache.forEach((pattern, v) => {
        const endX = grid.width - pattern.width;
        const endY = grid.height - pattern.height;
        for (let y = 0; y <= endY; y++) {
          for (let x = 0; x <= endX; x++) {
            if (this.matchesAt(grid, pattern, x, y)) {
              state.matches.set(
                this.placementKey(v, x, y, grid),
                pattern.elements.map(el => ({ x: x + el.x, y: y + el.y }))
              );
            }
          }
        }
      });
      return this.result(state, grid);
    }
    if (changed.length === 0) return this.result(state, grid);
    const area = grid.width * grid.height;

    // Only placements that cover a changed tile can have been broken; the rest of the
    // remembered matches are still valid without re-checking.
    const changedCells = new Set<number>();
    for (const { x, y } of changed) changedCells.add(y * width + x);
    for (const [key, positions] of state.matches) {
      if (!positions.some(p => changedCells.has(p.y * width + p.x))) continue;
      const v = Math.floor(key / area);
      const rem = key - v * area;
      const y = Math.floor(rem / width);
      const x = rem - y * width;
      if (!this.matchesAt(grid, this.cache[v], x, y)) state.matches.delete(key);
    }

    // Look for new matches around changed tiles, probing only through pattern elements
    // whose color matches the tile's new color.
    for (const { x: cx, y: cy } of changed) {
      const tile = grid.tiles[cy][cx];
      if (!tile.exists || tile.color === Color.Gray) continue;
      this.byColor.forEach((perColor, v) => {
        const pattern = this.cache[v];
        for (const el of perColor[tile.color]) {
          const x = cx - el.x;
          const y = cy - el.y;
          if (
            x < 0 ||
            y < 0 ||
            x > grid.width - pattern.width ||
            y > grid.height - pattern.height
          )
            continue;
          const key = this.placementKey(v, x, y, grid);
          if (state.matches.has(key)) continue;
          if (this.matchesAt(grid, pattern, x, y)) {
            state.matches.set(
              key,
              pattern.elements.map(e => ({ x: x + e.x, y: y + e.y }))
            );
          }
        }
      });
    }
    return this.result(state, grid);
  }

  /**
   * Enumerate every placement (offset position where the pattern could fit around the
   * wrap edges) for the current grid, indexing them by cell and required color code.
   */
  private buildWrapPlacements(state: BanPatternState, grid: GridData) {
    state.wrapPlacements = [];
    const size = grid.width * grid.height;
    state.wrapIndex = [[], [], [], []];
    for (const bucket of state.wrapIndex) {
      for (let i = 0; i < size; i++) bucket.push([]);
    }
    this.cache.forEach(pattern => {
      for (let y = -pattern.height; y < grid.height; y++) {
        for (let x = -pattern.width; x < grid.width; x++) {
          const cells: Position[] = [];
          const cellIdx: number[] = [];
          let valid = true;
          for (const el of pattern.elements) {
            const pos = grid.toArrayCoordinates(x + el.x, y + el.y);
            if (
              pos.x < 0 ||
              pos.x >= grid.width ||
              pos.y < 0 ||
              pos.y >= grid.height ||
              cells.some(p => p.x === pos.x && p.y === pos.y)
            ) {
              valid = false;
              break;
            }
            cells.push(pos);
            cellIdx.push(pos.y * grid.width + pos.x);
          }
          if (!valid) continue;
          const id = state.wrapPlacements.length;
          state.wrapPlacements.push({
            cells,
            cellIdx,
            codes: pattern.elements.map(el =>
              BanPatternState.colorCode(el.color)
            ),
          });
          pattern.elements.forEach((el, i) => {
            state.wrapIndex[BanPatternState.colorCode(el.color)][
              cellIdx[i]
            ].push(id);
          });
        }
      }
    });
  }

  private matchesWrapPlacement(
    state: BanPatternState,
    placement: WrapPlacement
  ) {
    const snap = state.snapshot!;
    for (let i = 0; i < placement.cellIdx.length; i++) {
      if (snap[placement.cellIdx[i]] !== placement.codes[i]) return false;
    }
    return true;
  }

  /**
   * Incremental validation with wrap-around, using the precomputed placement index.
   */
  private fastValidateWrap(
    state: BanPatternState,
    grid: GridData,
    changed: readonly Position[] | null
  ): RuleState {
    if (changed === null) {
      this.buildWrapPlacements(state, grid);
      state.matches.clear();
      state.wrapPlacements.forEach((placement, id) => {
        if (this.matchesWrapPlacement(state, placement))
          state.matches.set(id, placement.cells);
      });
      return this.result(state, grid);
    }
    if (changed.length === 0) return this.result(state, grid);
    const changedCells = new Set<number>();
    for (const { x, y } of changed) changedCells.add(y * grid.width + x);

    // Only placements that cover a changed tile can have been broken; the rest of the
    // remembered matches are still valid without re-checking.
    for (const id of [...state.matches.keys()]) {
      const placement = state.wrapPlacements[id];
      if (!placement.cellIdx.some(i => changedCells.has(i))) continue;
      if (!this.matchesWrapPlacement(state, placement))
        state.matches.delete(id);
    }

    // Look for new matches around changed tiles through the reverse index.
    const snap = state.snapshot!;
    for (const { x, y } of changed) {
      const idx = y * grid.width + x;
      const code = snap[idx];
      if (code < 2) continue;
      for (const id of state.wrapIndex[code][idx]) {
        if (state.matches.has(id)) continue;
        const placement = state.wrapPlacements[id];
        if (this.matchesWrapPlacement(state, placement))
          state.matches.set(id, placement.cells);
      }
    }
    return this.result(state, grid);
  }

  public copyWith({ pattern }: { pattern?: GridData }): this {
    return new BanPatternRule(pattern ?? this.pattern) as this;
  }

  public withPattern(pattern: GridData): this {
    return this.copyWith({ pattern });
  }
}

export const instance = new BanPatternRule(GridData.create([]));
