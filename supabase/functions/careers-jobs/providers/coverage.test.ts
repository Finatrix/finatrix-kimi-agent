import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adzunaCovers } from './coverage.ts';
import { SEARCH_COUNTRIES } from '../../../../src/careers/markets.ts';

// 2.0.1 audit m99: Adzuna was asked about every country, and a UAE search
// failed there every time.
describe('adzunaCovers', () => {
  it('covers the five Careers markets and Singapore', () => {
    for (const c of ['in', 'us', 'gb', 'au', 'nz', 'sg', 'GB']) expect(adzunaCovers(c)).toBe(true);
  });

  it('does not cover the UAE, so Adzuna is skipped there', () => {
    expect(adzunaCovers('ae')).toBe(false);
  });

  it('answers for every country the search offers', () => {
    const answered = SEARCH_COUNTRIES.map((c) => [c.value, adzunaCovers(c.value)]);
    expect(Object.fromEntries(answered)).toEqual({ us: true, gb: true, in: true, au: true, nz: true, sg: true, ae: false });
  });

  it('is the gate the Adzuna adapter uses', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toMatch(/id: 'adzuna',[\s\S]{0,400}supports: \(p\) => adzunaCovers\(p\.country\)/);
  });
});
