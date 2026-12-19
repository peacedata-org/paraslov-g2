// Only the latest partial is useful. Keep at most one SDK operation in flight.
export function latest<T = string>(send: (text: T) => Promise<void>, error: () => void) {
  let busy = false;
  let pending: T | undefined;
  let stopped = false;
  let waiters: (() => void)[] = [];
  async function flush() {
    busy = true;
    while (!stopped && pending !== undefined) {
      const text = pending;
      pending = undefined;
      try {
        await send(text);
      } catch {
        if (!stopped) error();
      }
    }
    busy = false;
    for (const resolve of waiters.splice(0)) resolve();
  }
  return {
    idle() {
      return busy ? new Promise<void>((resolve) => waiters.push(resolve)) : Promise.resolve();
    },
    post(this: void, text: T) {
      if (stopped) return;
      pending = text;
      if (!busy) void flush();
    },
    stop() {
      stopped = true;
      pending = undefined;
    },
  };
}
