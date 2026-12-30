import { describe, expect, it } from 'vitest';
import { requiresOptIn } from '../private-report/regions.js';

describe('private analytics regional choice', () => {
  it('requires an opt-in in the EEA, UK, Switzerland and EU outermost regions', () => {
    for (const country of ['AT', 'AX', 'BE', 'BG', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GF', 'GP', 'GR', 'HR', 'HU', 'IE', 'IS', 'IT', 'LI', 'LT', 'LU', 'LV', 'MF', 'MQ', 'MT', 'NL', 'NO', 'PL', 'PT', 'RE', 'RO', 'SE', 'SI', 'SK', 'YT'])
      expect(requiresOptIn(country)).toBe(true);
  });
  it('requires an opt-in for missing, invalid and Cloudflare unknown or Tor locations', () => {
    for (const country of [undefined, null, '', 'XX', 'ZZ', 'T1', 'EU', 'US ', 'us', 'QZ'])
      expect(requiresOptIn(country)).toBe(true);
  });
  it('allows the opt-out approach for recognized countries outside the opt-in region', () => {
    for (const country of ['US', 'CA', 'AU', 'JP', 'BR', 'PR', 'IN']) expect(requiresOptIn(country)).toBe(false);
  });
});
