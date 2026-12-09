export interface LatencySummary {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

const percentile = (sorted: readonly number[], fraction: number): number => {
  const index = Math.max(0, Math.ceil(fraction * sorted.length) - 1);
  return sorted[index] ?? 0;
};

/**
 * Computes nearest-rank summary statistics (min, p50, p95, p99, max) in milliseconds
 * without mutating the caller's sample array.
 */
export const summarizeLatencies = (
  samples: readonly number[]
): LatencySummary => {
  if (samples.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  for (const sample of samples) {
    if (!Number.isFinite(sample)) {
      throw new TypeError(
        `Latency sample must be a finite number; got ${sample}.`
      );
    }
  }
  // eslint-disable-next-line unicorn/no-array-sort -- The ES2022 target has no toSorted; this array is a local copy.
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted.at(-1) ?? 0,
  };
};
