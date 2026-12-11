import { expect, test } from "vite-plus/test";

import { summarizeLatencies } from "../scripts/performance-metrics";

test("summarizeLatencies computes nearest-rank percentiles without mutating input", () => {
  const unsorted = [50, 10, 40, 20, 30];
  const copy = [...unsorted];
  expect(summarizeLatencies(unsorted)).toEqual({
    count: 5,
    min: 10,
    p50: 30,
    p95: 50,
    p99: 50,
    max: 50,
  });
  expect(unsorted).toEqual(copy);
});

test("summarizeLatencies handles 100 sequential samples with exact nearest-rank cutoffs", () => {
  const samples = Array.from({ length: 100 }, (_, index) => 100 - index);
  expect(summarizeLatencies(samples)).toEqual({
    count: 100,
    min: 1,
    p50: 50,
    p95: 95,
    p99: 99,
    max: 100,
  });
});

test("summarizeLatencies handles empty and single-sample inputs", () => {
  expect(summarizeLatencies([])).toEqual({
    count: 0,
    min: 0,
    p50: 0,
    p95: 0,
    p99: 0,
    max: 0,
  });
  expect(summarizeLatencies([42.5])).toEqual({
    count: 1,
    min: 42.5,
    p50: 42.5,
    p95: 42.5,
    p99: 42.5,
    max: 42.5,
  });
});

test("summarizeLatencies rejects non-finite samples", () => {
  expect(() => summarizeLatencies([12, Number.NaN])).toThrow(/finite/iu);
  expect(() => summarizeLatencies([Number.POSITIVE_INFINITY])).toThrow(
    /finite/iu
  );
});
