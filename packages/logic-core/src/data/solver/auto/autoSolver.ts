import GridData from '../../grid.js';
import { Color, State } from '../../primitives.js';
import { instance as lyingSymbolInstance } from '../../rules/lyingSymbolRule.js';
import { instance as offByXInstance } from '../../rules/offByXRule.js';
import { instance as wrapAroundInstance } from '../../rules/wrapAroundRule.js';
import { allSolvers } from '../allSolvers.js';
import Solver from '../solver.js';
import UndercluedRule from '../../rules/undercluedRule.js';
import validateGrid from '../../validation/validate.js';
import Instruction from '../../instruction.js';
import UnsupportedSymbol from '../../symbols/unsupportedSymbol.js';

export default class AutoSolver extends Solver {
  public readonly id = 'auto';

  public readonly author = 'various contributors';

  public readonly description =
    'Automatically select and combine the fastest solvers based on supported instructions and environment.';

  public readonly supportsCancellation = true;

  private static readonly nonAdditiveInstructions = new Set([
    offByXInstance.id,
    lyingSymbolInstance.id,
    wrapAroundInstance.id,
  ]);

  public isGridSupported(grid: GridData): boolean {
    for (const solver of allSolvers.values()) {
      if (solver.id === this.id) continue;
      if (solver.isGridSupported(grid)) {
        return true;
      }
    }
    return false;
  }

  public isInstructionSupported(
    grid: GridData,
    instruction: Instruction
  ): boolean {
    for (const solver of allSolvers.values()) {
      if (solver.id === this.id) continue;
      if (solver.isInstructionSupported(grid, instruction)) {
        return true;
      }
    }
    return false;
  }

  protected async isEnvironmentSupported(): Promise<boolean> {
    for (const solver of allSolvers.values()) {
      if (solver.id === this.id) continue;
      if (await solver.environmentCheck.value) {
        return true;
      }
    }
    return false;
  }

  private fillSolution(grid: GridData, solution: GridData): GridData {
    return grid.withTiles(tiles => {
      return tiles.map((row, y) =>
        row.map((tile, x) => {
          if (!tile.exists || tile.fixed) return tile;
          const solutionTile = solution.tiles[y][x];
          return tile.withColor(solutionTile.color);
        })
      );
    });
  }

  private fixGrid(grid: GridData): GridData {
    return grid.withTiles(tiles => {
      return tiles.map(row =>
        row.map(tile => {
          if (tile.fixed) return tile;
          return tile.withFixed(tile.color !== Color.Gray);
        })
      );
    });
  }

  private async *solveWithProgress(
    solver: Solver,
    grid: GridData,
    progress: GridData,
    abortSignal?: AbortSignal
  ): AsyncGenerator<GridData | null> {
    for await (const updatedGrid of solver.solve(progress, abortSignal)) {
      if (abortSignal?.aborted) return;
      if (!updatedGrid) {
        yield updatedGrid;
        return;
      }
      yield this.fillSolution(grid, updatedGrid);
    }
  }

  private async solveOne(
    generator: AsyncGenerator<GridData | null>
  ): Promise<GridData | null> {
    for await (const grid of generator) {
      return grid;
    }
    return null;
  }

  private static logSolverFailure(solver: Solver, ex: unknown): void {
    console.error(
      `[AutoSolver] solver "${solver.id}" threw during the solve; treating it as unsupported for this grid`,
      ex
    );
  }

  private async *forwardSolve(
    solver: Solver,
    source: AsyncGenerator<GridData | null>
  ): AsyncGenerator<
    GridData | null,
    { failed: boolean; committed: GridData | null },
    void
  > {
    let committed: GridData | null = null;
    try {
      for await (const value of source) {
        yield value;
        if (!value) return { failed: false, committed };
        committed = value;
      }
      return { failed: false, committed };
    } catch (ex) {
      AutoSolver.logSolverFailure(solver, ex);
      return { failed: true, committed };
    }
  }

  private async *seekUniqueness(
    solver: Solver,
    source: AsyncGenerator<GridData | null>,
    committed: GridData
  ): AsyncGenerator<GridData | null, boolean, void> {
    try {
      const first = await source.next();
      if (first.done || first.value === null) return false;
      if (!first.value.colorEquals(committed)) {
        yield first.value;
        return true;
      }
      const second = await source.next();
      if (second.done) return false;
      yield second.value;
      return true;
    } catch (ex) {
      AutoSolver.logSolverFailure(solver, ex);
      return false;
    } finally {
      await source.return(undefined);
    }
  }

  public async *solve(
    grid: GridData,
    abortSignal?: AbortSignal
  ): AsyncGenerator<GridData | null> {
    if (
      !!grid.findRule(r => AutoSolver.nonAdditiveInstructions.has(r.id)) ||
      !!grid.findSymbol(s => AutoSolver.nonAdditiveInstructions.has(s.id))
    ) {
      let committed: GridData | null = null;
      for (const solver of allSolvers.values()) {
        if (solver.id === this.id) continue;
        if (!solver.isGridSupported(grid)) continue;
        if (committed === null) {
          const outcome = yield* this.forwardSolve(
            solver,
            solver.solve(grid, abortSignal)
          );
          if (!outcome.failed) return;
          committed = outcome.committed;
        } else if (
          yield* this.seekUniqueness(
            solver,
            solver.solve(grid, abortSignal),
            committed
          )
        ) {
          return;
        }
      }
      if (committed !== null) return;
      throw new Error('No solver supports the given grid');
    } else {
      let progressGrid = grid;
      let committed: GridData | null = null;
      for (const solver of allSolvers.values()) {
        if (solver.id === this.id) continue;
        if (committed !== null) {
          if (solver.isGridSupported(progressGrid)) {
            if (
              yield* this.seekUniqueness(
                solver,
                this.solveWithProgress(solver, grid, progressGrid, abortSignal),
                committed
              )
            ) {
              return;
            }
          } else if (solver.isGridSupported(grid)) {
            if (
              yield* this.seekUniqueness(
                solver,
                solver.solve(grid, abortSignal),
                committed
              )
            ) {
              return;
            }
          }
          continue;
        }
        if (solver.isGridSupported(progressGrid)) {
          const outcome = yield* this.forwardSolve(
            solver,
            this.solveWithProgress(solver, grid, progressGrid, abortSignal)
          );
          if (!outcome.failed) return;
          committed = outcome.committed;
        } else if (solver.isGridSupported(grid)) {
          const outcome = yield* this.forwardSolve(
            solver,
            solver.solve(grid, abortSignal)
          );
          if (!outcome.failed) return;
          committed = outcome.committed;
        } else {
          const undercluedGrid = progressGrid
            .withRules(rules =>
              rules.filter(r => solver.isInstructionSupported(progressGrid, r))
            )
            .withSymbols(symbols => {
              for (const [id, symbolList] of symbols.entries()) {
                symbols.set(
                  id,
                  symbolList.map(symbol => {
                    if (solver.isInstructionSupported(progressGrid, symbol))
                      return symbol;
                    return new UnsupportedSymbol(symbol.x, symbol.y);
                  })
                );
              }
              return symbols;
            })
            .addRule(new UndercluedRule());
          if (!solver.isGridSupported(undercluedGrid)) continue;
          let undercluedSolution: GridData | null;
          try {
            undercluedSolution = await this.solveOne(
              this.solveWithProgress(
                solver,
                progressGrid,
                undercluedGrid,
                abortSignal
              )
            );
          } catch (ex) {
            AutoSolver.logSolverFailure(solver, ex);
            continue;
          }
          if (undercluedSolution === null) continue;
          if (undercluedSolution.getTileCount(true, false, Color.Gray) === 0) {
            const result = this.fillSolution(grid, undercluedSolution);
            if (validateGrid(result, null).final !== State.Error) {
              yield result;
              yield null;
              return;
            } else {
              yield null;
              return;
            }
          }
          progressGrid = this.fixGrid(undercluedSolution);
        }
      }
      if (committed !== null) return;
      yield this.fillSolution(grid, progressGrid);
    }
  }
}
