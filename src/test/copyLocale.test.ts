import { describe, it, expect } from 'vitest';
import { countOf } from '../lib/plural';
import { formatDayLocal, leadingBlanks, weekdaysFromStart, weekStartDay } from '../lib/date';

describe('countOf', () => {
  it('uses the singular only for exactly one', () => {
    expect(countOf(1, 'data gap')).toBe('1 data gap');
    expect(countOf(0, 'data gap')).toBe('0 data gaps');
    expect(countOf(2, 'category', 'categories')).toBe('2 categories');
  });
});

describe('week start', () => {
  it('follows the locale', () => {
    expect(weekStartDay('en-US')).toBe(0);
    expect(weekStartDay('en-GB')).toBe(1);
    expect(weekStartDay('en-AU')).toBe(1);
  });
  it('rotates labels and blanks to match', () => {
    expect(weekdaysFromStart(['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], 1)).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']);
    expect(leadingBlanks(0, 1)).toBe(6); // a Sunday 1st in a Monday-first week
    expect(leadingBlanks(3, 0)).toBe(3);
  });
});

describe('formatDayLocal', () => {
  it('formats a bare day without shifting it', () => {
    expect(formatDayLocal('2026-12-01')).toMatch(/1/);
    expect(formatDayLocal('2026-12-01')).toMatch(/2026/);
    expect(formatDayLocal('')).toBe('');
  });
});
