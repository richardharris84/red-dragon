import { expect, it } from 'vitest';
import { initialGraphicsQuality } from '../client/graphics-quality.js';

it('uses High when bandwidth estimates are absent or unusable', () => {
  for (const connection of [undefined, {}, { downlink: 0 }, { downlink: NaN }, { downlink: -1 }, { downlink: '1' }])
    expect(initialGraphicsQuality(null, connection)).toBe('high');
});

it('chooses startup quality at the exact bandwidth thresholds', () => {
  for (const [downlink, quality] of [[1.49, 'low'], [1.5, 'medium'], [4.99, 'medium'], [5, 'high']])
    expect(initialGraphicsQuality(null, { downlink })).toBe(quality);
});

it('honors Save-Data and slow connection hints even with a fast downlink estimate', () => {
  expect(initialGraphicsQuality(null, { saveData: true, downlink: 10 })).toBe('low');
  for (const effectiveType of ['slow-2g', '2g'])
    expect(initialGraphicsQuality(null, { effectiveType, downlink: 10 })).toBe('low');
  expect(initialGraphicsQuality(null, { effectiveType: '3g', downlink: 10 })).toBe('medium');
  expect(initialGraphicsQuality(null, { effectiveType: '4g', downlink: 1 })).toBe('low');
});

it('preserves saved manual choices instead of applying automatic estimates', () => {
  expect(initialGraphicsQuality('high', { saveData: true, downlink: 1 })).toBe('high');
  expect(initialGraphicsQuality('low', { downlink: 10 })).toBe('low');
  expect(() => initialGraphicsQuality('invalid', {})).toThrow('Invalid graphics preference');
});
