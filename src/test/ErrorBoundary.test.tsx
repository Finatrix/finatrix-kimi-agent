import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import ErrorBoundary, { PageErrorBoundary } from '../components/ErrorBoundary';

function Boom(): never {
  throw new Error('boom');
}

describe('ErrorBoundary', () => {
  it('renders a graceful fallback when a child throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByText(/glitch on our end/i)).toBeInTheDocument();
    spy.mockRestore();
  });

  it('renders children when there is no error', () => {
    render(
      <ErrorBoundary>
        <div>safe content</div>
      </ErrorBoundary>
    );
    expect(screen.getByText('safe content')).toBeInTheDocument();
  });
});

describe('PageErrorBoundary (m126)', () => {
  let crash = true;
  function Flaky() {
    if (crash) throw new Error('boom');
    return <p>page content</p>;
  }

  function renderShell() {
    return render(
      <MemoryRouter initialEntries={['/tools/goals']}>
        <nav aria-label="Primary"><Link to="/tools/budget">Budget</Link></nav>
        <PageErrorBoundary>
          <Routes>
            <Route path="/tools/goals" element={<Flaky />} />
            <Route path="/tools/budget" element={<p>budget page</p>} />
          </Routes>
        </PageErrorBoundary>
      </MemoryRouter>,
    );
  }

  it('keeps the layout around a crashed page, and says so in place', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    crash = true;
    renderShell();
    expect(screen.getByRole('alert')).toHaveTextContent(/this page hit a problem/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/saved data is safe/i);
    expect(screen.queryByText(/glitch on our end/i)).toBeNull();
    // The navigation outside the page is still there and still works.
    fireEvent.click(screen.getByRole('link', { name: 'Budget' }));
    expect(screen.getByText('budget page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    spy.mockRestore();
  });

  it('"Try again" renders the same page again', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    crash = true;
    renderShell();
    crash = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('page content')).toBeInTheDocument();
    spy.mockRestore();
  });
});
