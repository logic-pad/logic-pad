import debounce from 'lodash/debounce.js';
import GridData from '../grid.js';
import { Serializer } from '../serializer/allSerializers.js';
import { GridState } from '../primitives.js';
import validateGrid from './validate.js';
import { ValidationCache } from './validationCache.js';

const SYNC_VALIDATION_THRESHOLD = 10000;

export class GridValidator {
  private worker: Worker | null = null;
  private busy = false;
  private pending: { grid: GridData; solution: GridData | null } | null = null;
  private stateListeners = new Set<(state: GridState) => void>();
  private loadListeners = new Set<() => void>();

  // Incremental validation cache for synchronous validation
  private readonly cache = new ValidationCache();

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
      const data = event.data as GridState | null;
      this.busy = false;
      if (this.pending) {
        this.dispatch();
        return;
      }
      if (data) {
        this.notifyState(data);
      }
      this.notifyLoad();
    };
    worker.onmessageerror = (error: MessageEvent) => {
      console.error('Validation worker error:', error);
      this.busy = false;
      this.pending = null;
      this.notifyLoad();
    };
    this.worker = worker;
    return worker;
  };

  private readonly dispatch = () => {
    const request = this.pending;
    if (!request) return;
    this.pending = null;
    this.busy = true;
    this.ensureWorker().postMessage({
      grid: Serializer.stringifyGrid(request.grid),
      solution: request.solution
        ? Serializer.stringifyGrid(request.solution)
        : null,
    });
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
      // Synchronous validation for small grids
      // to avoid the overhead of worker communication.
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
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.stateListeners.clear();
  };
}
