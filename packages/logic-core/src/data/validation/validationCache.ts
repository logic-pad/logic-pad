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
