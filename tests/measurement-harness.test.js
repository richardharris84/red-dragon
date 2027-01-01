import { expect, it } from 'vitest';
import { summarize } from '../scripts/measurement-harness.js';

it('summarizes measured samples using nearest-rank percentiles', () => {
  expect(summarize([9, 1, 2, 3])).toEqual({ count: 4, p50: 2, p95: 9, max: 9 });
  expect(() => summarize([])).toThrow('samples');
  expect(() => summarize([1, NaN])).toThrow('samples');
});
