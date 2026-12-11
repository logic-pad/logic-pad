import { Serializer } from '../serializer/allSerializers.js';
import validateGrid from './validate.js';
import { ValidationCache } from './validationCache.js';
import type GridData from '../grid.js';
import type Rule from '../rules/rule.js';

// Incremental validation cache persisted in this web worker
const cache = new ValidationCache();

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

onmessage = e => {
  const data = e.data as {
    grid: string;
    solution: string | null;
  };
  const grid = reuseRules(Serializer.parseGrid(data.grid));
  const solution = data.solution ? Serializer.parseGrid(data.solution) : null;
  const state = validateGrid(grid, solution, cache);
  postMessage(state);
};
