import { CachedAccess } from '../dataHelper.js';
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
  private entries = new Map<Instruction, ValidationEntry>();

  /**
   * Start an incremental validation pass for the given grid.
   * Called by `validateGrid`; do not call directly.
   */
  public begin(grid: GridData) {
    this.currentGrid = grid;
    const previous = this.previousGrid;
    this.changes = CachedAccess.of(() =>
      ValidationCache.computeChangedTiles(previous, grid)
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
   * of the current validation pass.
   */
  public get changedTiles(): CachedAccess<readonly Position[] | null> {
    return this.changes;
  }

  /**
   * Get the validation state associated with the given instruction, creating it on
   * demand.
   */
  public getOrCreateEntry<T extends ValidationEntry>(
    instruction: Instruction,
    create: () => T
  ): T {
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
    copy.entries = new Map(
      [...this.entries].map(([instruction, entry]) => [
        instruction,
        entry.clone(),
      ])
    );
    return copy;
  }

  /**
   * Compare the tiles of the previous grid against the current grid. Returns
   * `null` if the grids are not comparable (first pass or a resize).
   */
  private static computeChangedTiles(
    previous: GridData | null,
    current: GridData
  ): readonly Position[] | null {
    if (previous === null) return null;
    if (previous === current) return [];
    if (previous.width !== current.width || previous.height !== current.height)
      return null;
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
