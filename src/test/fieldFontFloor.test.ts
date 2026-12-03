import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * iOS zooms the page into any focused text field whose font is under 16px, and
 * never zooms back out: after the AI chat or search had been used, the tab bar
 * and profile button sat off-screen until the app restarted (M38, m120).
 *
 * The house rule is `font-size: max(<size>, var(--field-min-fs))`: the token
 * is 16px on touch screens and 0 elsewhere, so desktop keeps compact fields.
 * This guard reads every stylesheet, every inline <style> block and every
 * inline `style` on an <input>, <select> or <textarea>, and fails on a field
 * set below 16px without that floor.
 */

const SRC = join(__dirname, '..');
const NON_TEXT = /\[type=["']?(checkbox|radio|range|color|file|hidden|submit|button|image|reset)/;

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'test' || entry === 'content' || entry === '__fixtures__') continue;
      files(full, out);
    } else if (/\.(css|tsx?)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** True when a font-size value can come out under 16px on a touch screen. */
function underFloor(value: string): boolean {
  if (value.includes('--field-min-fs')) return false;
  const px = /(\d*\.?\d+)px/.exec(value);
  if (px) return parseFloat(px[1]) < 16;
  const rem = /(\d*\.?\d+)r?em\b/.exec(value);
  if (rem) return parseFloat(rem[1]) < 1;
  const bare = /^\s*(\d*\.?\d+)\s*$/.exec(value);
  return bare ? parseFloat(bare[1]) < 16 : false;
}

/** True when the selector's subject (its last compound) is a text field. */
function targetsField(selector: string): boolean {
  return selector.split(',').some((one) => {
    const parts = one.trim().split(/\s*[\s>+~]\s*/);
    const subject = parts[parts.length - 1] ?? '';
    if (/::/.test(subject) || NON_TEXT.test(subject)) return false;
    return /(^|[^\w-])(input|select|textarea)(?![\w-])/.test(subject)
      || /\.(fi|fs|fi-sm)(?![\w-])/.test(subject)
      || /\.[\w-]+-(input|select|textarea)(?![\w-])/.test(subject);
  });
}

function cssOffenders(file: string, text: string): string[] {
  const out: string[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rule.exec(text); m; m = rule.exec(text)) {
    const selector = m[1].trim().split('\n').pop()!.replace(/^.*[;`]/, '').trim();
    if (!targetsField(selector)) continue;
    const size = /font-size\s*:\s*([^;]+)/.exec(m[2]) ?? /(?:^|;)\s*font\s*:\s*([^;]+)/.exec(m[2]);
    if (size && underFloor(size[1])) {
      const line = text.slice(0, m.index + m[1].length).split('\n').length;
      out.push(`${relative(SRC, file)}:${line} ${selector} { font-size: ${size[1].trim()} }`);
    }
  }
  return out;
}

function jsxOffenders(file: string, text: string): string[] {
  const out: string[] = [];
  const open = /<(input|select|textarea)\b/g;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    // Walk to the tag's closing `>`, skipping any inside {…} expressions.
    let i = m.index + 1;
    for (let depth = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const tag = text.slice(m.index, i);
    if (/type=["'](checkbox|radio|range|color|file|hidden)["']/.test(tag)) continue;
    const style = /style=\{\{([\s\S]*?)\}\}/.exec(tag);
    const size = style && /fontSize:\s*('[^']*'|"[^"]*"|[\d.]+)/.exec(style[1]);
    if (size && underFloor(size[1].replace(/['"]/g, ''))) {
      out.push(`${relative(SRC, file)}:${text.slice(0, m.index).split('\n').length} <${m[1]}> fontSize ${size[1]}`);
    }
  }
  return out;
}

describe('text fields are at least 16px on touch screens', () => {
  it('every field below 16px goes through max(<size>, var(--field-min-fs))', () => {
    const offenders = files(SRC).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return file.endsWith('.css') ? cssOffenders(file, text) : [...cssOffenders(file, text), ...jsxOffenders(file, text)];
    });
    expect(offenders).toEqual([]);
  });

  it('flags the shapes that zoomed the iPhone, and passes the floor', () => {
    // A self-check, so the guard cannot quietly stop matching anything.
    expect(cssOffenders('x.css', '.fx-cmdk-input{flex:1;font-size:15px;}')).toHaveLength(1);
    expect(cssOffenders('x.css', '.fx-ai-composer textarea{font-size:15px;}')).toHaveLength(1);
    expect(cssOffenders('x.css', '.fx-tools .fi, .fx-tools .fs { font-size: 15px; }')).toHaveLength(1);
    expect(jsxOffenders('x.tsx', '<select id="s" onChange={(e) => go(e)} style={{ height: 34, fontSize: 12 }}>')).toHaveLength(1);
    expect(cssOffenders('x.css', '.fx-cmdk-input{font-size:max(15px, var(--field-min-fs));}')).toEqual([]);
    expect(cssOffenders('x.css', '.fx-search-kbd{font-size:11px;} .x input::placeholder{font-size:12px;}')).toEqual([]);
    expect(jsxOffenders('x.tsx', `<select style={{ fontSize: 'max(12px, var(--field-min-fs))' }}>`)).toEqual([]);
    expect(jsxOffenders('x.tsx', '<input type="checkbox" style={{ fontSize: 12 }} />')).toEqual([]);
  });
});
