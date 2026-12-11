import { handlesFinalValidation } from '../events/onFinalValidation.js';
import { handlesSymbolValidation } from '../events/onSymbolValidation.js';
import GridData from '../grid.js';
import { GridState, RuleState, State } from '../primitives.js';
import Symbol from '../symbols/symbol.js';
import type { ValidationCache } from './validationCache.js';

export function aggregateState(
  rules: readonly RuleState[],
  grid: GridData,
  symbols: ReadonlyMap<string, State[]>
) {
  if (rules.some(s => s.state === State.Error)) return State.Error;
  for (const [_, symbolList] of symbols) {
    if (symbolList.some(s => s === State.Error)) return State.Error;
  }

  if (
    rules.some(
      (s, idx) =>
        s.state === State.Incomplete && grid.rules[idx].necessaryForCompletion
    )
  )
    return State.Incomplete;
  for (const [key, symbolList] of symbols) {
    if (
      symbolList.some(
        (s, idx) =>
          s === State.Incomplete &&
          grid.symbols.get(key)![idx].necessaryForCompletion
      )
    )
      return State.Incomplete;
  }

  if (rules.length === 0 && symbols.size === 0) return State.Incomplete;

  return State.Satisfied;
}

export function applyFinalOverrides(
  grid: GridData,
  solution: GridData | null,
  state: GridState
) {
  grid.symbols.forEach(list => {
    list.forEach(sym => {
      if (handlesFinalValidation(sym)) {
        state = sym.onFinalValidation(grid, solution, state);
      }
    });
  });
  grid.rules.forEach(rule => {
    if (handlesFinalValidation(rule)) {
      state = rule.onFinalValidation(grid, solution, state);
    }
  });
  return state;
}

function validateGridInternal(
  grid: GridData,
  solution: GridData | null,
  cache?: ValidationCache
): GridState {
  let requireSolution = false;

  // validate all rules with self-contained logic
  const ruleStates = grid.rules.map(rule => {
    if (rule.validateWithSolution) requireSolution = true;
    return rule.validateGrid(grid, cache);
  });

  // validate all symbols with symbol overrides
  const symbolOverrideStates: State[][] = ruleStates.map(() => []);

  // only a few rules override symbol validation: skip the others entirely
  const symbolHandlers = grid.rules.filter(handlesSymbolValidation);

  const applySymbolOverrides = (
    grid: GridData,
    handlerIndex: number,
    symbol: Symbol,
    validator: (grid: GridData) => State
  ): State => {
    const rule = symbolHandlers[handlerIndex];
    if (rule) {
      const newValidator = (grid: GridData) =>
        applySymbolOverrides(grid, handlerIndex + 1, symbol, () =>
          validator(grid)
        );
      const result = rule.onSymbolValidation(grid, symbol, newValidator);
      if (result === undefined) {
        return newValidator(grid);
      }
      const index = grid.rules.indexOf(rule);
      symbolOverrideStates[index].push(result);
      return result;
    }
    return validator(grid);
  };

  const symbolStates = new Map<string, State[]>();
  grid.symbols.forEach((symbolList, id) =>
    symbolStates.set(
      id,
      symbolList.map(s => {
        if (s.validateWithSolution) requireSolution = true;
        return applySymbolOverrides(grid, 0, s, g =>
          s.validateSymbol(g, solution, cache)
        );
      })
    )
  );

  // apply the result of symbol overrides to the rules that provided them
  symbolOverrideStates.forEach((states, i) => {
    if (ruleStates[i].state !== State.Incomplete) return;
    if (states.some(s => s === State.Error))
      ruleStates[i] = { state: State.Error, positions: [] };
    else if (states.length > 0 && states.every(s => State.isSatisfied(s)))
      ruleStates[i] = { state: State.Satisfied };
  });

  let final = aggregateState(ruleStates, grid, symbolStates);

  // in addition to satisfying all rules and symbols, a solution must also fill the grid completely
  if (!requireSolution && State.isSatisfied(final)) {
    final = grid.isComplete.value ? State.Satisfied : State.Incomplete;
  }

  // return early if there is no need to validate against a solution
  if (
    State.isSatisfied(final) ||
    !requireSolution ||
    !solution ||
    solution.width !== grid.width ||
    solution.height !== grid.height
  ) {
    return applyFinalOverrides(grid, solution, {
      final,
      rules: ruleStates,
      symbols: symbolStates,
    });
  }

  // validate against the solution
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (
        grid.getTile(x, y).exists &&
        grid.getTile(x, y).color !== solution.getTile(x, y).color
      ) {
        return applyFinalOverrides(grid, solution, {
          final: State.Incomplete,
          rules: ruleStates,
          symbols: symbolStates,
        });
      }
    }
  }

  // mark all rules and symbols that are satisfied by the solution
  grid.rules.forEach((rule, i) => {
    if (rule.validateWithSolution) {
      ruleStates[i] = { ...ruleStates[i], state: State.Satisfied };
    }
  });
  grid.symbols.forEach((_, id) => {
    const symbolList = symbolStates.get(id)!;
    symbolList.forEach((_, i) => {
      const symbol = grid.symbols.get(id)![i];
      if (symbol.validateWithSolution) {
        symbolList[i] = State.Satisfied;
      }
    });
  });

  const finalState: GridState = {
    final: State.Satisfied,
    rules: ruleStates,
    symbols: symbolStates,
  };
  return applyFinalOverrides(grid, solution, finalState);
}

/**
 * Validate a grid and its solution, producing the state of every rule and symbol.
 *
 * @param grid The grid to validate.
 * @param solution The solution of the puzzle, if known.
 * @param cache Optional cache that opts in to incremental validation over successive
 * grids (see {@link ValidationCache}). When omitted, behavior is unchanged and every
 * rule and symbol performs a full validation.
 * @returns The validation state of the grid.
 */
export default function validateGrid(
  grid: GridData,
  solution: GridData | null,
  cache?: ValidationCache
): GridState {
  if (!cache) return validateGridInternal(grid, solution);
  cache.begin(grid);
  try {
    return validateGridInternal(grid, solution, cache);
  } finally {
    cache.end();
  }
}
