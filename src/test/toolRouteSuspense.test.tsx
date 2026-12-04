import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

vi.mock('../tools/pages/AllToolsPage', () => ({ default: () => <h1>All tools</h1> }));

import ToolRoute from '../tools/ToolRoute';

describe('ToolRoute loading (polish)', () => {
  it('lets a page that is still loading wait in the shell boundary, not a blank one of its own', async () => {
    // The shell's boundary is already on screen when a tab is tapped, so a
    // navigation (a transition) keeps the page being left until this one is
    // ready. A boundary inside ToolRoute was new on every switch from Home and
    // flashed blank for React's fallback throttle (~350ms on a first tap).
    render(
      <MemoryRouter initialEntries={['/tools/all']}>
        <Suspense fallback={<p>Shell skeleton</p>}>
          <Routes>
            <Route path="/tools/:toolId" element={<ToolRoute />} />
          </Routes>
        </Suspense>
      </MemoryRouter>,
    );
    expect(screen.getByText('Shell skeleton')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'All tools' })).toBeInTheDocument();
  });
});
