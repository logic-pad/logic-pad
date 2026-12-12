import { Serializer } from '../serializer/allSerializers.js';
import validateGrid from './validate.js';
import { ValidationCache } from './validationCache.js';
import {
  decodeTile,
  type ValidationRequest,
  type ValidationResponse,
} from './gridPatch.js';
import type GridData from '../grid.js';
import type Rule from '../rules/rule.js';

// Incremental validation cache persisted in this web worker
const cache = new ValidationCache();

// The grids from the last request; patch requests are applied on top of them.
let lastGrid: GridData | null = null;
let lastSolution: GridData | null = null;

// Rules are stateless: their incremental validation state lives in the cache, keyed by
// rule instance. Deserialized grids create new rule instances for every message, so
// when a rule's serialized form is unchanged, the previous instance is reused to keep
// its cache entries alive.
let rulePool = new Map<string, Rule>();

function reuseRules(grid: GridData): GridData {
  const previous = rulePool;
  const next = new Map<string, Rule>();
  const rules = grid.rules.map(rule => {
    const key = Serializer.stringifyRule(rule);
    const reused = previous.get(key) ?? rule;
    const pool = next.get(key);
    if (!pool) next.set(key, reused);
    return reused;
  });
  rulePool = next;
  return grid.withRules(rules);
}

function applyPatch(grid: GridData, cells: number[]): GridData {
  const { width } = grid;
  const tiles = grid.tiles.map(row => row.slice());
  for (let i = 0; i < cells.length; i += 2) {
    const idx = cells[i];
    tiles[Math.floor(idx / width)][idx % width] = decodeTile(cells[i + 1]);
  }
  // Skipping sanitization and events keeps every instruction instance identical to the
  // one the validation cache is keyed by.
  return grid.copyWith({ tiles }, false, false);
}

onmessage = e => {
  const data = e.data as ValidationRequest;
  try {
    let grid: GridData;
    let solution: GridData | null;
    if (data.kind === 'patch') {
      if (!lastGrid) throw new Error('Patch request without a base grid');
      grid = applyPatch(lastGrid, data.cells);
      solution =
        data.solution.kind === 'same'
          ? lastSolution
          : data.solution.grid
            ? Serializer.parseGrid(data.solution.grid)
            : null;
    } else {
      grid = reuseRules(Serializer.parseGrid(data.grid));
      solution = data.solution ? Serializer.parseGrid(data.solution) : null;
    }
    lastGrid = grid;
    lastSolution = solution;
    const state = validateGrid(grid, solution, cache);
    postMessage({
      state,
    } satisfies ValidationResponse);
  } catch (error) {
    // Ask the main thread to resend a full grid.
    lastGrid = null;
    lastSolution = null;
    postMessage({
      error: error instanceof Error ? error.message : String(error),
    } satisfies ValidationResponse);
  }
};
