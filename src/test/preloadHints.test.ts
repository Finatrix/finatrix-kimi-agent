// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin, UserConfig } from 'vite';

/**
 * Safari logged three "preloaded but not used" warnings on tool routes: both
 * fonts and the main script.
 *
 *  - The main script: a lazy chunk that imports from the entry listed the
 *    entry among its preloads, so Vite's helper added a modulepreload link for
 *    a script the page had already run from its own <script> tag.
 *  - Geist Mono: preloaded on every page, drawn by almost none in their first
 *    seconds.
 */
const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');

describe('preload hints', () => {
  it('preload only the text face, never Geist Mono', () => {
    const preloads = [...html.matchAll(/<link\s+rel="preload"[^>]*>/g)].map((m) => m[0]);
    expect(preloads.some((l) => l.includes('/fonts/Geist-Variable.woff2'))).toBe(true);
    expect(preloads.some((l) => l.includes('GeistMono'))).toBe(false);
  });

  it('never ask a lazy chunk to preload the entry script, which is already loaded', async () => {
    const factory = (await import('../../vite.config')).default as unknown as (env: { command: string; mode: string }) => UserConfig;
    const config = factory({ command: 'serve', mode: 'test' });
    const plugin = (config.plugins as Plugin[]).find((p) => p?.name === 'fx-record-entry-chunks')!;
    const bundle = {
      'assets/index-entry.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-entry.js' },
      'assets/react-x.js': { type: 'chunk', isEntry: false, fileName: 'assets/react-x.js' },
    };
    (plugin.generateBundle as (this: unknown, o: unknown, b: unknown) => void).call({}, {}, bundle);
    const preload = config.build!.modulePreload as { resolveDependencies: (f: string, d: string[], c: unknown) => string[] };
    expect(preload.resolveDependencies('assets/Page.js', ['assets/index-entry.js', 'assets/react-x.js'], { hostId: 'x', hostType: 'js' }))
      .toEqual(['assets/react-x.js']);
  });
});
