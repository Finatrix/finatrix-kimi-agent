import { describe, it, expect, beforeEach } from 'vitest';
import { lazy } from 'react';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { AuthProvider } from '../context/AuthContext';
import ToolsLayout from '../tools/ToolsLayout';
import { TOOLS } from '../lib/tools';

function renderShell(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Routes>
          <Route path="/tools" element={<ToolsLayout />}>
            <Route path=":toolId" element={<div>tool-outlet-content</div>} />
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

describe('ToolsLayout shell', () => {
  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  it('mounts the unified shell: brand, every tool tab, currency selector', async () => {
    renderShell('/tools/budget');
    // Brand appears in the app bar, as the home link.
    expect(screen.getByRole('link', { name: 'FinatriX home' })).toBeInTheDocument();
    // Every tool is present in the nav, under the SHORT label the landing page
    // uses — the bar carries twelve destinations and the full names put it on a
    // second line at every realistic desktop width.
    const nav = document.querySelector('#mainNav') as HTMLElement;
    for (const t of TOOLS) {
      expect(within(nav).getByText(t.short)).toBeInTheDocument();
    }
    // …plus the screens that only exist behind sign-in.
    for (const label of ['Dashboard', 'Reports', 'Calendar', 'Careers · 2027']) {
      expect(within(nav).getByText(label)).toBeInTheDocument();
    }
    // Currency selector defaults to INR. One in the header; on a phone the
    // same control lives on the All tools page (there is no drawer copy).
    const currency = screen.getAllByLabelText('Display currency');
    expect(currency).toHaveLength(1);
    for (const sel of currency) expect(sel).toHaveValue('INR');
    // The routed tool content renders once the sync gate opens.
    expect(await screen.findByText('tool-outlet-content')).toBeInTheDocument();
  });

  it('marks the active tool tab', async () => {
    renderShell('/tools/lifemap');
    await screen.findByText('tool-outlet-content');
    const active = document.querySelector('.fx-navpills a.on');
    expect(active?.textContent).toBe('LifeMap');
  });
});

describe('a tool page that is still loading (m135)', () => {
  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  it('keeps the shell and holds the page\'s space with the skeleton', async () => {
    // A page chunk still on its way. Without a boundary inside the shell this
    // suspended the whole app (its fallback replaced the shell), and the
    // footer row sat right under the app bar until the page landed and pushed
    // it down: a layout shift on every first visit.
    const Pending = lazy(() => new Promise<never>(() => {}));
    render(
      <MemoryRouter initialEntries={['/tools/budget']}>
        <AuthProvider>
          <Routes>
            <Route path="/tools" element={<ToolsLayout />}>
              <Route path=":toolId" element={<Pending />} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'FinatriX home' })).toBeInTheDocument();
    const skeleton = await screen.findByRole('status', { name: 'Loading your data' });
    expect(skeleton).toHaveStyle({ minHeight: '100svh' });
  });
});
