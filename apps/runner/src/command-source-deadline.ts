import type { CommandPreparationFailureReason } from "@concord/contracts";

export class CommandSourceError extends Error {
  constructor(
    readonly reason: CommandPreparationFailureReason,
    readonly retryable = false,
  ) {
    super(reason);
  }
}

export class CommandSourceDeadline {
  private readonly expiresAt: number;
  readonly signal: AbortSignal;

  constructor(milliseconds: number, parent?: AbortSignal) {
    this.expiresAt = performance.now() + milliseconds;
    this.signal = AbortSignal.any([
      AbortSignal.timeout(milliseconds),
      ...(parent ? [parent] : []),
    ]);
  }

  get expired() {
    return this.signal.aborted || performance.now() >= this.expiresAt;
  }

  remaining(maximum = Infinity) {
    if (this.expired)
      throw new CommandSourceError("source_deadline_exceeded", true);
    return Math.min(maximum, Math.max(0, this.expiresAt - performance.now()));
  }

  // Only race read-only authority checks. Writers keep their locks until reaped.
  async verify<T>(
    work: (signal: AbortSignal) => Promise<T>,
    maximum = 10_000,
  ): Promise<T> {
    const signal = AbortSignal.any([
      this.signal,
      AbortSignal.timeout(Math.ceil(this.remaining(maximum))),
    ]);
    let abort = () => {};
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () =>
        reject(
          new CommandSourceError(
            this.expired
              ? "source_deadline_exceeded"
              : "source_transport_unavailable",
            true,
          ),
        );
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      const result = await Promise.race([interrupted, work(signal)]);
      this.remaining();
      return result;
    } catch (error) {
      if (error instanceof CommandSourceError) throw error;
      this.remaining();
      throw new CommandSourceError("source_transport_unavailable", true);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}
