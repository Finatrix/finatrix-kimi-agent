/**
 * Supply-chain guard: DOMPurify must stay unreachable.
 *
 * DOMPurify is not a FinatriX dependency. It arrives only through jsPDF, which
 * calls it from a single place: `doc.html()`, jsPDF's HTML-to-PDF renderer.
 * FinatriX never calls that (every export draws its PDF with text and shape
 * calls) and never imports DOMPurify, so DOMPurify never runs. The December
 * 2026 advisories (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) additionally need
 * the SAFE_FOR_TEMPLATES option, which neither FinatriX nor jsPDF sets.
 *
 * That reasoning is the ACCEPTED entry in scripts/audit-production-deps.mjs,
 * and it is only valid while it stays true. This test is the tripwire: it fails
 * the build the moment the app starts reaching DOMPurify.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const srcRoot = join(__dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'test') continue; // this file names the APIs it forbids
      sourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Ways the app could start running DOMPurify: importing it, or calling jsPDF's
 * html(). Only a call matches: prose such as "tools-app.html (the …)" has a space.
 */
const REACHES_DOMPURIFY = /['"]dompurify['"]|\bDOMPurify\b|\bSAFE_FOR_TEMPLATES\b|\.html\(/;

describe('DOMPurify stays unreachable', () => {
  it("no source file imports DOMPurify or calls jsPDF's html() renderer", () => {
    const files = sourceFiles(srcRoot);
    expect(files.length).toBeGreaterThan(100); // the scan really saw the app
    const offenders = files.filter((f) => REACHES_DOMPURIFY.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
