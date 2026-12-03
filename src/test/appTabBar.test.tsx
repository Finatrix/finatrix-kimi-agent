import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../context/AuthContext';
import AppTabBar from '../components/AppTabBar';
import Profile from '../pages/Profile';

const native = vi.hoisted(() => ({ on: true }));
vi.mock('../native/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/platform')>()),
  isNativeApp: () => native.on,
}));

function renderAt(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><AppTabBar /></MemoryRouter>);
}

describe('the tab bar outside the tools shell (m128)', () => {
  beforeEach(() => { native.on = true; });
  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove('fx-tabbar-on');
  });

  it.each(['/learn', '/learn/budgeting', '/learn/budgeting/50-30-20-rule', '/profile'])('stays on %s in the apps', async (path) => {
    renderAt(path);
    const bar = await screen.findByRole('navigation', { name: 'App' });
    expect(within(bar).getAllByRole('link').map((a) => a.getAttribute('href')))
      .toEqual(['/tools/dashboard', '/tools/budget', '/tools/expenses', '/tools/goals', '/tools/all']);
    // Nothing is marked current: none of the five is this page.
    expect(within(bar).queryByRole('link', { current: 'page' })).toBeNull();
    // The page is padded so its last lines clear the bar.
    expect(document.documentElement).toHaveClass('fx-tabbar-on');
  });

  it.each(['/', '/pricing', '/login', '/learned'])('is not added to %s', (path) => {
    const { container } = renderAt(path);
    expect(container).toBeEmptyDOMElement();
  });

  it('is not added on the website, where these pages keep the site header', () => {
    native.on = false;
    const { container } = renderAt('/learn');
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Profile "Back to tools" (m129)', () => {
  afterEach(() => cleanup());

  it('goes to the tools list, not to whichever tool was open last', () => {
    native.on = false;
    render(<MemoryRouter initialEntries={['/profile']}><AuthProvider><Profile /></AuthProvider></MemoryRouter>);
    expect(screen.getByRole('link', { name: /Back to tools/ })).toHaveAttribute('href', '/tools/all');
  });
});
