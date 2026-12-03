import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * m123: the installed app's name and description said "for India" in every
 * country. FinatriX serves seven markets; the install prompt, the home-screen
 * label and the app switcher read these fields.
 */
const manifest = JSON.parse(readFileSync(join(__dirname, '../../public/manifest.webmanifest'), 'utf8')) as Record<string, unknown>;

describe('web app manifest', () => {
  it('names no single country', () => {
    for (const field of ['name', 'short_name', 'description'] as const) {
      expect(String(manifest[field]), field).not.toMatch(/india|₹|\bINR\b/i);
    }
    expect(manifest.lang).toBe('en');
  });
});
