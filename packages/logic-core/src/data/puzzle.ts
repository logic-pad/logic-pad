import { z } from 'zod';
import GridData from './grid.js';
import { Color, GridState, PuzzleType, State } from './primitives.js';
import validateGrid from './validate.js';
import type Rule from './rules/rule.js';

// Rules keep incremental validation caches. The alternate-solution checks validate
// grids that differ a lot from the main one, so they get their own rule clones
// (one set per scenario) to avoid thrashing the caches of the main grid's rules.
const altRuleClones: WeakMap<Rule, Rule>[] = [];

function withAltRules(grid: GridData, slot: number): GridData {
  const clones = (altRuleClones[slot] ??= new WeakMap<Rule, Rule>());
  return grid.withRules(
    grid.rules.map(rule => {
      let clone = clones.get(rule);
      if (!clone) {
        clone = rule.copyWith({});
        clones.set(rule, clone);
      }
      return clone;
    })
  );
}

export type PuzzleMetadata = {
  /**
   * The title of the puzzle. (required)
   */
  title: string;
  /**
   * The author of the puzzle. (required)
   */
  author: string;
  /**
   * A description of the puzzle. (can be empty)
   */
  description: string;
  /**
   * The difficulty of the puzzle, from 0 to 10. (required)
   *
   * 0 represents an unrated puzzle, 6-10 represent star difficulties.
   */
  difficulty: number;
};

export const MetadataSchema = z.strictObject(
  {
    title: z.string('Title must be a string').min(1, 'Title must not be empty'),
    author: z
      .string('Author must be a string')
      .min(1, 'Author must not be empty'),
    description: z.string('Description must be a string'),
    difficulty: z
      .number('Difficulty must be a number')
      .int('Difficulty must be an integer')
      .min(0, 'Difficulty must be at least 0')
      .max(10, 'Difficulty must be at most 10'),
  },
  'Data must be an object'
);

export const PuzzleSchema = MetadataSchema.extend({
  grid: z.instanceof(GridData, { error: 'Grid must be a GridData instance' }),
  solution: z
    .instanceof(GridData, { error: 'Solution must be a GridData instance' })
    .nullable(),
}).strict();

export type PuzzleData = {
  /**
   * The grid of the puzzle. (required)
   *
   * You must fix all given cells in the grid. The rest of the cells will be cleared.
   */
  grid: GridData;
  /**
   * The solution to the puzzle. (optional)
   *
   * You should provide a solution if a rule requires it. Otherwise, the rule can never be satisfied.
   *
   * If there are no rules that require a solution, this field will be ignored.
   */
  solution: GridData | null;
};

export type Puzzle = PuzzleMetadata & PuzzleData;

/**
 * Checks if two puzzles are equal.
 */
export function puzzleEquals(a: Puzzle, b: Puzzle): boolean {
  return (
    a.title === b.title &&
    a.author === b.author &&
    a.description === b.description &&
    a.difficulty === b.difficulty &&
    a.grid.equals(b.grid) &&
    ((a.solution === null && b.solution === null) ||
      (!!a.solution && !!b.solution && a.solution.equals(b.solution)))
  );
}

/**
 * Get the types of a puzzle based on its grid properties. The returned types are ordered by their priority.
 * The first type is the most important one.
 */
export function getPuzzleTypes(grid: GridData): PuzzleType[] {
  const types: PuzzleType[] = [];
  let logic = true;
  if (grid.musicGrid.value) {
    types.push(PuzzleType.Music);
    logic = false;
  }
  if (grid.completePattern.value) {
    types.push(PuzzleType.Pattern);
    logic = false;
  }
  if (grid.underclued.value) {
    types.push(PuzzleType.Underclued);
  }
  if (logic) {
    types.push(PuzzleType.Logic);
  }
  return types;
}

export interface PuzzleChecklistItem {
  id: string;
  success: boolean;
  mandatory: boolean;
}

export interface PuzzleChecklist {
  items: PuzzleChecklistItem[];
  isValid: boolean;
}

function getAlternateGrids(gridWithSolution: GridData): (() => GridData)[] {
  const base = () => gridWithSolution.resetTiles();
  return [
    () => base().floodFillAll(Color.Gray, Color.Light, false),
    () => base().floodFillAll(Color.Gray, Color.Dark, false),
    () =>
      gridWithSolution.withTiles(tiles =>
        tiles.map(row =>
          row.map(t =>
            t.exists && !t.fixed && t.color !== Color.Gray
              ? t.withColor(t.color === Color.Light ? Color.Dark : Color.Light)
              : t
          )
        )
      ),
  ];
}

/**
 * Builds the incremental validation caches used by the checklist ahead of time,
 * in small chunks so that the caller can yield between them.
 * @returns A generator; each step validates a batch of rules.
 */
export function* warmUpChecklistCaches(
  gridWithSolution: GridData
): Generator<void> {
  const BATCH = 25;
  const alternates = getAlternateGrids(gridWithSolution);
  for (let slot = 0; slot < alternates.length; slot++) {
    const grid = withAltRules(alternates[slot](), slot);
    for (let i = 0; i < grid.rules.length; i += BATCH) {
      for (const rule of grid.rules.slice(i, i + BATCH)) {
        rule.fastValidateGrid(grid);
      }
      yield;
    }
  }
}

export function validatePuzzleChecklist(
  metadata: PuzzleMetadata,
  gridWithSolution: GridData,
  state: GridState
): PuzzleChecklist {
  const checklist: PuzzleChecklist = {
    items: [],
    isValid: true,
  };
  checklist.items.push({
    id: 'metadataValid',
    success: MetadataSchema.safeParse(metadata).success,
    mandatory: true,
  });
  checklist.items.push({
    id: 'gridValid',
    success: gridWithSolution.width > 0 && gridWithSolution.height > 0,
    mandatory: true,
  });
  if (gridWithSolution.requireSolution()) {
    checklist.items.push({
      id: 'autoValidation',
      success: false,
      mandatory: false,
    });
    checklist.items.push({
      id: 'solutionIsNotEmpty',
      success: gridWithSolution.musicGrid.value
        ? gridWithSolution.tiles.some(row =>
            row.some(tile => !tile.fixed && tile.color === Color.Dark)
          )
        : gridWithSolution.tiles.some(row =>
            row.some(tile => !tile.fixed && tile.color !== Color.Gray)
          ),
      mandatory: true,
    });
  } else {
    const isComplete = gridWithSolution.isComplete();
    checklist.items.push({
      id: 'autoValidation',
      success: true,
      mandatory: false,
    });
    checklist.items.push({
      id: 'solutionIsComplete',
      success: isComplete,
      mandatory: true,
    });
    checklist.items.push({
      id: 'solutionIsValid',
      success: state.final !== State.Error,
      mandatory: true,
    });
    if (isComplete) {
      const grid = gridWithSolution.resetTiles();
      if (
        grid.colorEquals(gridWithSolution) ||
        gridWithSolution.getTileCount(true, false, Color.Dark) === 0 ||
        gridWithSolution.getTileCount(true, false, Color.Light) === 0
      ) {
        checklist.items.push({
          id: 'solutionIsNotTrivial',
          success: false,
          mandatory: false,
        });
      } else {
        const checkAlt = (altGrid: GridData, slot: number) => {
          const altState = validateGrid(
            withAltRules(altGrid, slot),
            gridWithSolution
          );
          return State.isSatisfied(altState.final);
        };
        const alternates = getAlternateGrids(gridWithSolution);
        if (alternates.some((make, slot) => checkAlt(make(), slot))) {
          checklist.items.push({
            id: 'noTrivialAlt',
            success: false,
            mandatory: false,
          });
        }
      }
    }
  }
  checklist.isValid = !checklist.items.some(x => !x.success && x.mandatory);
  return checklist;
}
