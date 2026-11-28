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
import { GridChangeHandler } from '../events/onGridChange.js';
import TileData from '../tile.js';
import Rule, { SearchVariant } from './rule.js';

interface WrapPlacement {
  cells: Position[];
  cellIdx: number[];
  codes: number[];
}

// 0: missing, 1: gray, 2: light, 3: dark
function colorCode(color: Color): number {
  return color === Color.Dark ? 3 : color === Color.Light ? 2 : 1;
}

function tileCode(tile: TileData): number {
  return tile.exists ? colorCode(tile.color) : 0;
}

type Tiles = readonly (readonly TileData[])[];

// The helpers below are shared by all ban pattern rules, so that the O(width * height) work
// is done once per grid instead of once per rule. Code arrays are never mutated after creation.
const codesCache = new WeakMap<Tiles, Uint8Array>();
const diffCache = new WeakMap<Uint8Array, WeakMap<Uint8Array, number[]>>();
const completeCache = new WeakMap<Tiles, boolean>();

function getCodes(grid: GridData): Uint8Array {
  let codes = codesCache.get(grid.tiles);
  if (!codes) {
    const { width, height } = grid;
    codes = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = grid.tiles[y];
      for (let x = 0; x < width; x++) {
        codes[y * width + x] = tileCode(row[x]);
      }
    }
    codesCache.set(grid.tiles, codes);
  }
  return codes;
}

function getChanged(oldCodes: Uint8Array, newCodes: Uint8Array): number[] {
  let perOld = diffCache.get(oldCodes);
  if (!perOld) {
    perOld = new WeakMap();
    diffCache.set(oldCodes, perOld);
  }
  let changed = perOld.get(newCodes);
  if (!changed) {
    changed = [];
    for (let i = 0; i < newCodes.length; i++) {
      if (oldCodes[i] !== newCodes[i]) changed.push(i);
    }
    perOld.set(newCodes, changed);
  }
  return changed;
}

function isGridComplete(grid: GridData): boolean {
  let complete = completeCache.get(grid.tiles);
  if (complete === undefined) {
    complete = grid.isComplete();
    completeCache.set(grid.tiles, complete);
  }
  return complete;
}

export default class BanPatternRule extends Rule implements GridChangeHandler {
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

  // Implementations bound to the current grid type (wrap-around or not).
  private wrapped = false;
  private fullImpl: (grid: GridData) => RuleState = g => this.validateNoWrap(g);
  private fastImpl: (grid: GridData) => RuleState = g =>
    this.fastValidateNoWrap(g);

  // Incremental state, built by the first full pass.
  private snapshot: Uint8Array | null = null;
  private snapWidth = -1;
  private snapHeight = -1;
  private snapWrapRule: unknown = null;
  private matches = new Map<number, Position[]>();
  // Wrap-around only: precomputed placements and the reverse index cell -> placements, per color code
  private wrapPlacements: WrapPlacement[] = [];
  private wrapIndex: number[][][] = [];

  /**
   * Bind validateGrid / fastValidateGrid to the implementations matching the grid type.
   */
  private bind(wrapped: boolean) {
    this.wrapped = wrapped;
    if (wrapped) {
      this.fullImpl = g => this.validateWrap(g);
      this.fastImpl = g => this.fastValidateWrap(g);
    } else {
      this.fullImpl = g => this.validateNoWrap(g);
      this.fastImpl = g => this.fastValidateNoWrap(g);
    }
    this.snapshot = null;
  }

  public onGridChange(newGrid: GridData): this {
    const wrapped = !!newGrid.wrapAround.value;
    if (wrapped !== this.wrapped) this.bind(wrapped);
    return this;
  }

  /**
   * Full validation, scanning the whole grid.
   */
  public validateGrid(grid: GridData): RuleState {
    if (!!grid.wrapAround.value !== this.wrapped) this.bind(!this.wrapped);
    return this.fullImpl(grid);
  }

  /**
   * Incremental validation. The first call (or a call after the grid size / wrap-around changed)
   * does a full pass and remembers every match. Later calls only re-examine the placements
   * around the tiles that changed since the previous call.
   */
  public fastValidateGrid(grid: GridData): RuleState {
    if (!!grid.wrapAround.value !== this.wrapped) this.bind(!this.wrapped);
    return this.fastImpl(grid);
  }

  private validateNoWrap(grid: GridData): RuleState {
    for (const pattern of this.cache) {
      const endX = grid.width - pattern.width;
      const endY = grid.height - pattern.height;
      for (let y = 0; y <= endY; y++) {
        for (let x = 0; x <= endX; x++) {
          if (this.matchesAt(grid, pattern, x, y)) {
            return {
              state: State.Error,
              positions: pattern.elements.map(tile => ({
                x: x + tile.x,
                y: y + tile.y,
              })),
            };
          }
        }
      }
    }
    return { state: grid.isComplete() ? State.Satisfied : State.Incomplete };
  }

  private validateWrap(grid: GridData): RuleState {
    for (const pattern of this.cache) {
      const endX = grid.width - 1;
      const endY = grid.height - 1;
      for (let y = -pattern.height; y <= endY; y++) {
        for (let x = -pattern.width; x <= endX; x++) {
          let match = true;
          const visited: Position[] = [];
          for (const tile of pattern.elements) {
            const pos = grid.toArrayCoordinates(x + tile.x, y + tile.y);
            if (visited.some(p => p.x === pos.x && p.y === pos.y)) {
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
            return { state: State.Error, positions: visited };
          }
        }
      }
    }
    return { state: grid.isComplete() ? State.Satisfied : State.Incomplete };
  }

  private matchesAt(
    grid: GridData,
    pattern: Shape,
    x: number,
    y: number
  ): boolean {
    for (const el of pattern.elements) {
      const t = grid.tiles[y + el.y][x + el.x];
      if (!t.exists || t.color !== el.color) return false;
    }
    return true;
  }

  private result(grid: GridData): RuleState {
    const first = this.matches.values().next();
    if (!first.done) {
      return { state: State.Error, positions: first.value };
    }
    return { state: isGridComplete(grid) ? State.Satisfied : State.Incomplete };
  }

  /**
   * Update the snapshot and return the indices of the cells whose code changed,
   * or null if the snapshot was not usable (a full pass is required).
   */
  private diffSnapshot(grid: GridData): number[] | null {
    const { width, height } = grid;
    const reusable =
      this.snapshot !== null &&
      this.snapWidth === width &&
      this.snapHeight === height &&
      this.snapWrapRule === grid.wrapAround.value;
    const codes = getCodes(grid);
    const changed = reusable ? getChanged(this.snapshot!, codes) : null;
    this.snapshot = codes;
    this.snapWidth = width;
    this.snapHeight = height;
    this.snapWrapRule = grid.wrapAround.value;
    return changed;
  }

  private placementKey(v: number, x: number, y: number, grid: GridData) {
    return (v * grid.height + y) * grid.width + x;
  }

  private fastValidateNoWrap(grid: GridData): RuleState {
    const changed = this.diffSnapshot(grid);
    const width = grid.width;
    if (changed === null) {
      this.matches.clear();
      this.cache.forEach((pattern, v) => {
        const endX = grid.width - pattern.width;
        const endY = grid.height - pattern.height;
        for (let y = 0; y <= endY; y++) {
          for (let x = 0; x <= endX; x++) {
            if (this.matchesAt(grid, pattern, x, y)) {
              this.matches.set(
                this.placementKey(v, x, y, grid),
                pattern.elements.map(el => ({ x: x + el.x, y: y + el.y }))
              );
            }
          }
        }
      });
      return this.result(grid);
    }
    if (changed.length === 0) return this.result(grid);

    // drop matches that were broken by the changes
    for (const key of [...this.matches.keys()]) {
      const v = Math.floor(key / (grid.width * grid.height));
      const rem = key - v * grid.width * grid.height;
      const y = Math.floor(rem / width);
      const x = rem - y * width;
      if (!this.matchesAt(grid, this.cache[v], x, y)) this.matches.delete(key);
    }

    // look for new matches around changed tiles, only through pattern tiles of the new color
    for (const idx of changed) {
      const cy = Math.floor(idx / width);
      const cx = idx - cy * width;
      const color = grid.tiles[cy][cx];
      if (!color.exists || color.color === Color.Gray) continue;
      this.byColor.forEach((perColor, v) => {
        const pattern = this.cache[v];
        for (const el of perColor[color.color]) {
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
          if (this.matches.has(key)) continue;
          if (this.matchesAt(grid, pattern, x, y)) {
            this.matches.set(
              key,
              pattern.elements.map(e => ({ x: x + e.x, y: y + e.y }))
            );
          }
        }
      });
    }
    return this.result(grid);
  }

  private buildWrapPlacements(grid: GridData) {
    this.wrapPlacements = [];
    const size = grid.width * grid.height;
    this.wrapIndex = [[], [], [], []];
    for (const idx of this.wrapIndex) {
      for (let i = 0; i < size; i++) idx.push([]);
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
          const id = this.wrapPlacements.length;
          this.wrapPlacements.push({
            cells,
            cellIdx,
            codes: pattern.elements.map(el => colorCode(el.color)),
          });
          pattern.elements.forEach((el, i) => {
            this.wrapIndex[colorCode(el.color)][cellIdx[i]].push(id);
          });
        }
      }
    });
  }

  private matchesWrapPlacement(p: WrapPlacement): boolean {
    const snap = this.snapshot!;
    for (let i = 0; i < p.cellIdx.length; i++) {
      if (snap[p.cellIdx[i]] !== p.codes[i]) return false;
    }
    return true;
  }

  private fastValidateWrap(grid: GridData): RuleState {
    const changed = this.diffSnapshot(grid);
    if (changed === null) {
      this.buildWrapPlacements(grid);
      this.matches.clear();
      this.wrapPlacements.forEach((p, id) => {
        if (this.matchesWrapPlacement(p)) this.matches.set(id, p.cells);
      });
      return this.result(grid);
    }
    if (changed.length === 0) return this.result(grid);

    for (const id of [...this.matches.keys()]) {
      if (!this.matchesWrapPlacement(this.wrapPlacements[id]))
        this.matches.delete(id);
    }
    const snap = this.snapshot!;
    for (const idx of changed) {
      const code = snap[idx];
      if (code < 2) continue;
      for (const id of this.wrapIndex[code][idx]) {
        if (this.matches.has(id)) continue;
        const p = this.wrapPlacements[id];
        if (this.matchesWrapPlacement(p)) this.matches.set(id, p.cells);
      }
    }
    return this.result(grid);
  }

  public copyWith({ pattern }: { pattern?: GridData }): this {
    return new BanPatternRule(pattern ?? this.pattern) as this;
  }

  public withPattern(pattern: GridData): this {
    return this.copyWith({ pattern });
  }
}

export const instance = new BanPatternRule(GridData.create([]));
