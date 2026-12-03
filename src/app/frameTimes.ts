/**
 * Frame-time statistics for comparing settings: samples are kept per configuration (a string key
 * built from the settings that affect the cost), and the statistics restart whenever the
 * configuration changes, so a number never mixes two modes. GPU timer results arrive a few frames
 * late, so each one carries the key it was measured under, and late arrivals from an earlier
 * configuration are dropped.
 */
export interface FrameTimeSummary {
  count: number;
  median: number;
  /** 10th and 90th percentiles. */
  low: number;
  high: number;
  mean: number;
}

export class FrameTimes {
  private key = "";
  private readonly samples: number[] = [];

  constructor(readonly window = 120) {}

  /** Starts over if `key` differs from the current configuration. */
  setKey(key: string): void {
    if (key === this.key) return;
    this.key = key;
    this.samples.length = 0;
  }

  /** Adds a sample measured under `key` (ignored if that is no longer the current one). */
  add(milliseconds: number, key = this.key): void {
    if (key !== this.key || !Number.isFinite(milliseconds)) return;
    this.samples.push(milliseconds);
    if (this.samples.length > this.window) this.samples.shift();
  }

  summary(): FrameTimeSummary | null {
    const count = this.samples.length;
    if (!count) return null;
    const sorted = [...this.samples].sort((first, second) => first - second);
    const at = (fraction: number) => sorted[Math.min(count - 1, Math.floor(fraction * count))];
    return {
      count,
      median: at(0.5),
      low: at(0.1),
      high: at(0.9),
      mean: sorted.reduce((sum, value) => sum + value, 0) / count,
    };
  }
}

/** "4.21 ms (median of 120 frames, 4.05–4.60)" or a hint while there are few samples. */
export function describeFrameTimes(
  label: string,
  summary: FrameTimeSummary | null,
  continuous: boolean,
): string {
  if (!summary) return `${label}: measuring…`;
  const spread = summary.count >= 5 ? `, 10–90%: ${summary.low.toFixed(2)}–${summary.high.toFixed(2)}` : "";
  const hint = !continuous && summary.count < 30 ? " · turn on continuous redraw for steady numbers" : "";
  return `${label} ${summary.median.toFixed(2)} ms (median of ${summary.count} frames${spread})${hint}`;
}
