import { array, CachedAccess } from '../dataHelper.js';
import { Color } from '../primitives.js';
import type GridData from '../grid.js';
import type Instruction from '../instruction.js';
import type { Position } from '../primitives.js';

/**
 * A piece of stateful data owned by a single rule or symbol inside a ValidationCache.
 */
export interface ValidationEntry {
  /**
   * Create a copy of this entry that can be advanced over further grids independently
   * of the original. Used by {@link ValidationCache.clone}.
   */
  clone(): ValidationEntry;
}

/**
 * Mutable, stateful companion for `validateGrid` that enables incremental validation.
 *
 * Grid data, rules, and symbols are immutable and stateless, so all cached validation
 * state lives here instead. The cache remembers the grid from the previous validation
 * pass, and, keyed by instruction instance, whatever per-rule/symbol state those
 * instructions need to skip re-validating areas of the grid that have not changed.
 *
 * Incremental validation is opt-in: create one cache and keep it for the lifetime of a
 * stream of related validations, then pass it as the third parameter of `validateGrid`.
 * Without a cache, `validateGrid` performs full revalidation every time.
 *
 * ```ts
 * const cache = new ValidationCache();
 * validateGrid(grid, solution);         // full validation
 * validateGrid(editedGrid, solution, cache); // incremental vs grid
 * ```
 *
 * The cache is clonable, so backtracking solvers can fork it at a guess and validate
 * speculative grids without disturbing the main timeline.
 */
export class ValidationCache {
  private previousGrid: GridData | null = null;
  private currentGrid: GridData | null = null;
  private changes: CachedAccess<readonly Position[] | null> = CachedAccess.of(
    () => null
  );
  private regions: CachedAccess<boolean[][] | null> = CachedAccess.of(
    () => null
  );
  private entries = new Map<Instruction, ValidationEntry>();
  // Instructions that were validated during the previous pass and the pass in
  // progress; an instruction absent from the previous pass has no cached state to
  // incrementally update, so it must not receive a diff.
  private validated = new Set<Instruction>();
  private previouslyValidated: ReadonlySet<Instruction> = this.validated;

  /**
   * Start an incremental validation pass for the given grid.
   * Called by `validateGrid`; do not call directly.
   */
  public begin(grid: GridData) {
    const previous = this.previousGrid;
    // A resize or wrap-around change invalidates everything
    if (previous !== null && !ValidationCache.isCompatible(previous, grid))
      this.entries.clear();
    this.currentGrid = grid;
    this.validated = new Set();
    this.changes = CachedAccess.of(() =>
      ValidationCache.computeChangedTiles(previous, grid)
    );
    this.regions = CachedAccess.of(() =>
      previous === null
        ? null
        : ValidationCache.computeRegions(previous, grid, this.changes)
    );
  }

  /**
   * Finish the validation pass started by {@link begin}: advance the timeline and evict
   * the entries of instructions that are no longer part of the grid.
   * Called by `validateGrid`; do not call directly.
   */
  public end() {
    if (this.currentGrid === null) return;
    this.previousGrid = this.currentGrid;
    this.previouslyValidated = this.validated;
    const active = new Set<Instruction>(this.currentGrid.rules);
    this.currentGrid.symbols.forEach(symbols =>
      symbols.forEach(symbol => active.add(symbol))
    );
    for (const instruction of this.entries.keys()) {
      if (!active.has(instruction)) this.entries.delete(instruction);
    }
  }

  /**
   * The tiles whose values changed between the previously validated grid and the grid
   * of the current validation pass. Computed once per pass and shared by all
   * instructions.
   *
   * Returns `null` whenever the instruction must run a full pass instead:
   * - no previous pass exists yet,
   * - the grid geometry changed (resize / wrap-around), which also evicted all entries,
   * - or `instruction` was not validated during the previous pass, so its cached state
   *   (if any) does not describe this grid — e.g. a rule added mid-timeline.
   */
  public getChangedTiles(instruction: Instruction): readonly Position[] | null {
    if (!this.previouslyValidated.has(instruction)) return null;
    return this.changes.value;
  }

  /**
   * A `height x width` grid of flags saying whether the region containing
   * each cell changed shape, size or color between the previously validated grid and
   * the grid of the current pass.
   *
   * Like {@link getChangedTiles}, returns `null` when the instruction must run a
   * full pass: no previous pass, an incompatible grid, or the instruction was
   * absent from the previous pass.
   */
  public getRegionDiff(instruction: Instruction): boolean[][] | null {
    if (!this.previouslyValidated.has(instruction)) return null;
    return this.regions.value;
  }

  /**
   * Get the validation state associated with the given instruction, creating it on
   * demand.
   */
  public getOrCreateEntry<T extends ValidationEntry>(
    instruction: Instruction,
    create: () => T
  ): T {
    this.validated.add(instruction);
    const existing = this.entries.get(instruction);
    if (existing !== undefined) return existing as T;
    const entry = create();
    this.entries.set(instruction, entry);
    return entry;
  }

  /**
   * Create an independent copy of this cache at its current point in the validation
   * timeline.
   */
  public clone(): ValidationCache {
    const copy = new ValidationCache();
    copy.previousGrid = this.previousGrid;
    copy.currentGrid = this.currentGrid;
    copy.changes = this.changes;
    copy.regions = this.regions;
    copy.validated = new Set(this.validated);
    copy.previouslyValidated = new Set(this.previouslyValidated);
    copy.entries = new Map(
      [...this.entries].map(([instruction, entry]) => [
        instruction,
        entry.clone(),
      ])
    );
    return copy;
  }

  /**
   * Whether incremental validation can bridge the two grids at all: they must have the
   * same size and the same wrap-around rule values. Changes to other grid properties
   * (zones, connections, symbols) are left to the instructions that depend on them.
   */
  private static isCompatible(previous: GridData, current: GridData): boolean {
    if (previous.width !== current.width || previous.height !== current.height)
      return false;
    if (previous.wrapAround.value === current.wrapAround.value) return true;
    if (!!previous.wrapAround.value !== !!current.wrapAround.value)
      return false;
    if (
      !!previous.wrapAround.value &&
      !!current.wrapAround.value &&
      previous.wrapAround.value.horizontal ===
        current.wrapAround.value.horizontal &&
      previous.wrapAround.value.vertical === current.wrapAround.value.vertical
    )
      return true;
    return false;
  }

  /**
   * Compare the regions of the previous grid against the current grid. A cell is
   * flagged when any region containing it changed its shape, size or colors; regions
   * are defined per anchor color (the flood set of that color plus gray, ignoring
   * zone borders), so a cell may belong to several regions and all of them are checked.
   * Returns `null` if the grids are not comparable.
   */
  private static computeRegions(
    previous: GridData,
    current: GridData,
    changes: CachedAccess<readonly Position[] | null>
  ): boolean[][] | null {
    if (!ValidationCache.isCompatible(previous, current)) return null;
    const { width, height } = current;
    const changed = changes.value;
    if (changed === null) return null;
    const map = array(width, height, () => false);
    if (changed.length === 0) return map;

    // Closed neighborhood of the changed tiles in array coordinates, mapped through
    // the (unchanged, by compatibility) wrap configuration.
    const seeds = new Set<number>();
    for (const { x, y } of changed) {
      seeds.add(y * width + x);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const n = current.toArrayCoordinates(x + dx, y + dy);
        if (n.x >= 0 && n.x < width && n.y >= 0 && n.y < height)
          seeds.add(n.y * width + n.x);
      }
    }

    for (const color of [Color.Dark, Color.Light, Color.Gray]) {
      const examined = new Set<number>();
      for (const seed of seeds) {
        if (examined.has(seed)) continue;
        const sx = seed % width;
        const sy = (seed / width) | 0;
        const seedTile = current.tiles[sy][sx];
        if (
          !seedTile.exists ||
          (seedTile.color !== color && seedTile.color !== Color.Gray)
        )
          continue;
        const cells: number[] = [];
        let anchor = -1;
        current.iterateArea(
          { x: sx, y: sy },
          t => t.color === color || t.color === Color.Gray,
          (t, x, y) => {
            const idx = y * width + x;
            cells.push(idx);
            examined.add(idx);
            if (anchor === -1 && t.color === color) anchor = idx;
          }
        );
        // A gray-only component is not a region of an anchor color.
        if (anchor === -1) continue;
        const ax = anchor % width;
        const ay = (anchor / width) | 0;
        let same = previous.tiles[ay][ax].exists;
        if (same) {
          const prevCells = new Set<number>();
          let prevSize = 0;
          previous.iterateArea(
            { x: ax, y: ay },
            t => t.color === color || t.color === Color.Gray,
            (_t, x, y) => {
              prevCells.add(y * width + x);
              prevSize++;
            }
          );
          same =
            prevSize === cells.length &&
            cells.every(
              idx =>
                prevCells.has(idx) &&
                previous.tiles[(idx / width) | 0][idx % width].color ===
                  current.tiles[(idx / width) | 0][idx % width].color
            );
        }
        if (same) continue;
        for (const idx of cells) map[(idx / width) | 0][idx % width] = true;
      }
    }
    return map;
  }

  /**
   * Compare the tiles of the previous grid against the current grid. Returns
   * `null` if the grids are not comparable (first pass, resize, or wrap change).
   */
  private static computeChangedTiles(
    previous: GridData | null,
    current: GridData
  ): readonly Position[] | null {
    if (previous === null) return null;
    if (previous === current) return [];
    if (!ValidationCache.isCompatible(previous, current)) return null;
    const changed: Position[] = [];
    for (let y = 0; y < current.height; y++) {
      const row = current.tiles[y];
      const previousRow = previous.tiles[y];
      for (let x = 0; x < current.width; x++) {
        if (!row[x].equals(previousRow[x])) changed.push({ x, y });
      }
    }
    return changed;
  }
}
