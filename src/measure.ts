/** What is measured about one page. A value that could not be measured is left out. */
export type PageMeasurements = {
  /** Until the largest content showed, for the page the document was opened on. */
  loadMs?: number;
  /** The slowest response to a click, tap or key press. */
  reactMs?: number;
  /** How much the page moved by itself (cumulative layout shift). */
  layoutShift?: number;
  /** While the page was open and visible. */
  activeSeconds?: number;
};
type ShiftEntry = PerformanceEntry & { value: number; hadRecentInput: boolean };
type InteractionEntry = PerformanceEntry & { interactionId?: number };

const visible = () => document.visibilityState === "visible";

/** Measures one page at a time and reports it when the page is left or hidden. */
export class PageMeter {
  private page?: string;
  private since?: number;
  private activeMs = 0;
  private loadMs?: number;
  private reactMs?: number;
  private shift = 0;
  private window = { value: 0, start: 0, end: 0 };
  /** Loading can be measured once, and only for a document that opened in front. */
  private loading = visible() && performance.now() < 60_000;
  private reported = false;
  private observers: PerformanceObserver[] = [];

  constructor(private readonly report: (page: string, values: PageMeasurements) => void, private readonly hidden: () => void) {
    this.observe<PerformanceEntry>("largest-contentful-paint", entries => {
      const last = entries[entries.length - 1];
      if (last && this.loading) this.loadMs = last.startTime;
    });
    this.observe<InteractionEntry>("event", entries => {
      for (const entry of entries)
        if (entry.interactionId) this.reactMs = Math.max(this.reactMs ?? 0, entry.duration);
    }, { durationThreshold: 40 });
    this.observe<ShiftEntry>("layout-shift", entries => {
      for (const entry of entries) {
        if (entry.hadRecentInput) continue;
        const joins = this.window.value > 0 && entry.startTime - this.window.end < 1000 && entry.startTime - this.window.start < 5000;
        this.window = joins ? { ...this.window, value: this.window.value + entry.value, end: entry.startTime }
          : { value: entry.value, start: entry.startTime, end: entry.startTime };
        this.shift = Math.max(this.shift, this.window.value);
      }
    });
    document.addEventListener("visibilitychange", this.change);
    globalThis.addEventListener?.("pagehide", this.leave);
  }

  start(page: string): void {
    if (page === this.page) return;
    this.finish();
    this.page = page;
    this.reported = false;
    this.resetSpeed();
    this.since = visible() ? performance.now() : undefined;
  }

  /** Ends the current page. The next `start` begins a new one. */
  stop(): void {
    this.finish();
    this.page = undefined;
    this.since = undefined;
    this.activeMs = 0;
  }

  /** Reports what was measured since the last report. Loading belongs to the first one. */
  finish(): void {
    if (this.page === undefined) return;
    for (const observer of this.observers) this.deliver(observer);
    if (this.since !== undefined) {
      this.activeMs += performance.now() - this.since;
      this.since = visible() ? performance.now() : undefined;
    }
    const activeSeconds = Math.round(this.activeMs / 1000);
    const values: PageMeasurements = {};
    if (activeSeconds > 0) values.activeSeconds = Math.min(activeSeconds, 86_400);
    if (!this.reported && this.loading && this.loadMs !== undefined) values.loadMs = Math.min(Math.round(this.loadMs), 600_000);
    if (this.reactMs !== undefined) values.reactMs = Math.min(Math.round(this.reactMs), 600_000);
    // A page that did not move is worth saying once.
    if (this.supportsShift && (!this.reported || this.shift > 0)) values.layoutShift = Math.min(Math.round(this.shift * 10_000) / 10_000, 100);
    this.loading = false;
    if (!Object.keys(values).length) return;
    this.reported = true;
    this.resetSpeed();
    // Keep the part of a second that was rounded away.
    this.activeMs = Math.max(0, this.activeMs - activeSeconds * 1000);
    this.report(this.page, values);
  }

  dispose(): void {
    this.finish();
    this.page = undefined;
    for (const observer of this.observers) observer.disconnect();
    document.removeEventListener("visibilitychange", this.change);
    globalThis.removeEventListener?.("pagehide", this.leave);
  }

  private resetSpeed(): void {
    this.reactMs = undefined;
    this.shift = 0;
    this.window = { value: 0, start: 0, end: 0 };
  }

  private supportsShift = false;
  private readonly handlers = new Map<PerformanceObserver, (entries: PerformanceEntry[]) => void>();
  private deliver(observer: PerformanceObserver) {
    const entries = observer.takeRecords();
    if (entries.length) this.handlers.get(observer)?.(entries);
  }
  private observe<T extends PerformanceEntry>(type: string, handle: (entries: T[]) => void, options: object = {}): void {
    try {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
      const observer = new PerformanceObserver(list => handle(list.getEntries() as T[]));
      observer.observe({ type, buffered: true, ...options });
      this.handlers.set(observer, handle as (entries: PerformanceEntry[]) => void);
      this.observers.push(observer);
      if (type === "layout-shift") this.supportsShift = true;
    } catch {
      /* A browser without this measurement reports the others. */
    }
  }
  private readonly change = () => {
    if (visible()) this.since ??= performance.now();
    else this.leave();
  };
  private readonly leave = () => {
    this.finish();
    this.since = undefined;
    this.hidden();
  };
}
