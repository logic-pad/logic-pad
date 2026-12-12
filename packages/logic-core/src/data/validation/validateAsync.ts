import debounce from 'lodash/debounce.js';
import GridData from '../grid.js';
import { Serializer } from '../serializer/allSerializers.js';
import { GridState } from '../primitives.js';
import validateGrid from './validate.js';
import { ValidationCache } from './validationCache.js';
import {
  canPatch,
  diffTiles,
  type ValidationRequest,
  type ValidationResponse,
} from './gridPatch.js';

// Grids at most this large are always validated synchronously to avoid the overhead
// of worker communication.
const SYNC_VALIDATION_THRESHOLD = 10000;

export class GridValidator {
  private worker: Worker | null = null;
  private busy = false;
  private pending: { grid: GridData; solution: GridData | null } | null = null;
  private stateListeners = new Set<(state: GridState) => void>();
  private loadListeners = new Set<() => void>();

  // Incremental validation cache for synchronous validation
  private readonly cache = new ValidationCache();

  // The last grids handed to the worker; subsequent tile-only edits are sent as patches
  // against them. Reset whenever the worker state is unknown (errors, restarts).
  private lastSent: { grid: GridData; solution: GridData | null } | null = null;

  // The worker is kept alive to retain caches
  // Requests made while it is busy must wait until completion to be processed
  // A new request overwrites the old pending request
  private readonly ensureWorker = () => {
    if (this.worker) return this.worker;
    const worker = new Worker(
      new URL('./validateAsyncWorker.js', import.meta.url),
      { type: 'module' }
    );
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as ValidationResponse | null;
      this.busy = false;
      if (data && 'error' in data) {
        // The worker lost its grid state; the next dispatch falls back to full
        // serialization.
        this.lastSent = null;
      }
      if (this.pending) {
        this.dispatch();
        return;
      }
      if (data && 'state' in data) {
        this.notifyState(data.state);
      }
      this.notifyLoad();
    };
    worker.onmessageerror = () => {
      console.error('Validation worker message error');
      this.busy = false;
      this.pending = null;
      // The undecodable message never reached the worker, so lastSent is stale.
      this.lastSent = null;
      this.notifyLoad();
    };
    worker.onerror = error => {
      console.error('Validation worker error:', error);
      this.busy = false;
      this.pending = null;
      this.lastSent = null;
      this.worker?.terminate();
      this.worker = null;
      this.notifyLoad();
    };
    this.worker = worker;
    return worker;
  };

  private readonly serializeSolution = (
    solution: GridData | null
  ): string | null => (solution ? Serializer.stringifyGrid(solution) : null);

  private readonly dispatch = () => {
    const request = this.pending;
    if (!request) return;
    this.pending = null;
    this.busy = true;
    let message: ValidationRequest;
    if (canPatch(this.lastSent?.grid, request.grid)) {
      message = {
        kind: 'patch',
        cells: diffTiles(this.lastSent!.grid, request.grid),
        solution:
          request.solution === this.lastSent!.solution
            ? ({ kind: 'same' } as const)
            : { kind: 'new', grid: this.serializeSolution(request.solution) },
      };
    } else {
      message = {
        kind: 'full',
        grid: Serializer.stringifyGrid(request.grid),
        solution: this.serializeSolution(request.solution),
      };
    }
    this.lastSent = request;
    this.ensureWorker().postMessage(message);
    this.notifyLoad();
  };

  private readonly validateGridDebounced = debounce(
    (grid: GridData, solution: GridData | null) => {
      this.pending = { grid, solution };
      if (!this.busy) this.dispatch();
    },
    300,
    { leading: true, trailing: true }
  );

  public readonly validateGrid = (
    grid: GridData,
    solution: GridData | null
  ) => {
    if (grid.width * grid.height <= SYNC_VALIDATION_THRESHOLD) {
      const state = validateGrid(grid, solution, this.cache);
      this.notifyState(state);
    } else {
      this.validateGridDebounced(grid, solution);
    }
  };

  private readonly notifyState = (state: GridState) => {
    this.stateListeners.forEach(listener => listener(state));
  };

  public readonly subscribeToState = (listener: (state: GridState) => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  private readonly notifyLoad = () => {
    this.loadListeners.forEach(listener => listener());
  };

  public readonly subscribeToLoad = (listener: () => void) => {
    this.loadListeners.add(listener);
    return () => {
      this.loadListeners.delete(listener);
    };
  };

  public readonly isLoading = () => {
    return this.busy || this.pending !== null;
  };

  public readonly delete = () => {
    this.validateGridDebounced.cancel();
    this.pending = null;
    this.busy = false;
    this.lastSent = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.stateListeners.clear();
  };
}
