import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOL_IDS } from '../shared/toolCount';

/**
 * m133: on Expenses (and Budget) the footer line appeared twice at the end of
 * the page: the page's own `ToolFoot`, then the tool guide that ToolRoute puts
 * under every public calculator, which closes with the same disclaimer and
 * links. A public calculator leaves that line to the guide.
 */
const tools = join(__dirname, '../tools');
const route = readFileSync(join(tools, 'ToolRoute.tsx'), 'utf8');

describe('one footer per tool page', () => {
  it.each(TOOL_IDS)('%s leaves the footer line to its guide', (id) => {
    const file = new RegExp(`\\b${id}: page\\(\\(\\) => import\\('\\./(pages/\\w+)'\\)\\)`).exec(route)?.[1];
    expect(file, `ToolRoute has no page for ${id}`).toBeTruthy();
    // A page may still close with a note of its own ("Projections assume …");
    // it may not repeat the disclaimer and links the guide ends with.
    const feet = readFileSync(join(tools, `${file}.tsx`), 'utf8').match(/<ToolFoot>[\s\S]*?<\/ToolFoot>/g) ?? [];
    for (const foot of feet) expect(foot).not.toMatch(/financial advice|\/privacy|\/terms/i);
  });

  it('the guide\'s line keeps the links the page footer had', () => {
    const guide = readFileSync(join(tools, 'ui/ToolEducation.tsx'), 'utf8');
    expect(guide).toMatch(/not financial advice/);
    for (const to of ['/privacy', '/terms']) expect(guide).toContain(`to="${to}"`);
  });
});
