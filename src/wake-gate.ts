export interface WakeGateOptions {
  batchMs: number;
  canWake(): boolean;
  wake(): void;
}

/** Turns any number of requests into one wake-up, at a moment that does not interrupt the agent or the user. */
export class WakeGate {
  readonly #options: WakeGateOptions;
  #timer: NodeJS.Timeout | undefined;
  #stoppedByUser = false;
  #dialogOpen = false;

  constructor(options: WakeGateOptions) {
    this.#options = options;
  }

  /** The delay runs from the first request, so a steady stream cannot postpone the wake-up. */
  request(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      if (!this.#stoppedByUser && !this.#dialogOpen && this.#options.canWake()) { this.#options.wake(); }
    }, this.#options.batchMs);
  }

  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  agentSettled(aborted: boolean): void {
    if (aborted) { this.#stoppedByUser = true; }
  }

  userPrompted(): void {
    this.#stoppedByUser = false;
  }

  setDialogOpen(open: boolean): void {
    this.#dialogOpen = open;
  }
}
