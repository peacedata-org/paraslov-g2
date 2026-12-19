// The sender samples the current game when a slot is available. Never enqueue
// snapshots or start a second SDK call, even if a slow call appears to time out.
export class LatestFrame {
  private dirty = false;
  private busy = false;
  private paused = false;
  private timer?: ReturnType<typeof setTimeout>;
  private earliest = 0;
  private failures = 0;
  private stopped = false;

  constructor(
    private send: () => Promise<void | false>,
    private status: (message: string) => void,
    private confirmed: () => void,
  ) {}

  request() {
    this.dirty = true;
    this.schedule();
  }

  pause(value: boolean) {
    this.paused = value;
    if (!value) this.request();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule() {
    if (this.timer !== undefined || !this.dirty || this.busy || this.paused || this.stopped) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        if (!this.paused && !this.stopped) void this.flush();
      },
      Math.max(0, this.earliest - performance.now()),
    );
  }

  private async flush() {
    this.busy = true;
    this.dirty = false;
    this.earliest = performance.now() + 250;
    const slow = setTimeout(() => {
      if (!this.stopped) this.status("G2 · waiting for SDK");
    }, 3000);
    try {
      const result = await this.send();
      if (this.stopped || result === false) return;
      this.confirmed();
      this.failures = 0;
      this.status("Even G2 · experimental");
    } catch (error) {
      if (this.stopped) return;
      const retry = ++this.failures <= 2;
      this.earliest = performance.now() + 500 * Math.min(this.failures, 4);
      this.dirty ||= retry;
      const reason = error instanceof Error ? error.message : "send failed";
      this.status(`G2 · ${reason} · ${retry ? "retrying" : "move to retry"}`);
    } finally {
      clearTimeout(slow);
      this.busy = false;
      this.schedule();
    }
  }
}
