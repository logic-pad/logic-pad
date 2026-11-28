import type GridData from './grid.js';
import type Rule from './rules/rule.js';
import { Serializer } from './serializer/allSerializers.js';
import validateGrid from './validate.js';

// Rule instances hold incremental validation caches (e.g. ban patterns),
// so they are reused across requests when their serialized form is unchanged.
let ruleCache = new Map<string, Rule[]>();

function reuseRules(grid: GridData): GridData {
  const previous = ruleCache;
  const next = new Map<string, Rule[]>();
  const rules = grid.rules.map(rule => {
    const key = Serializer.stringifyRule(rule);
    const pool = previous.get(key);
    const reused = pool?.pop() ?? rule;
    const used = next.get(key);
    if (used) used.push(reused);
    else next.set(key, [reused]);
    return reused;
  });
  ruleCache = next;
  return grid.withRules(rules);
}

onmessage = e => {
  const data = e.data as {
    id?: number;
    grid: string;
    solution: string | null;
  };
  const grid = reuseRules(Serializer.parseGrid(data.grid));
  const solution = data.solution ? Serializer.parseGrid(data.solution) : null;
  const state = validateGrid(grid, solution);
  postMessage({ id: data.id, state });
};
