/**
 * 2.0.1 small-page fixes: sign-in forms (M43, m121, m142, m143), the 404 button
 * (m122), unknown tool ids (m137), the Reference breadcrumb (m139), the Careers
 * launch pages (m140) and the signed-out Groups explainer (m141).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
}));
vi.mock('../context/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: () => h.auth,
}));
vi.mock('../lib/analytics', () => ({ track: vi.fn(), trackPageView: vi.fn() }));

import Login from '../pages/Login';
import Signup from '../pages/Signup';
import ResetPassword from '../pages/ResetPassword';
import NotFound from '../pages/NotFound';
import ToolRoute from '../tools/ToolRoute';
import CareersAvailability from '../pages/careers/CareersAvailability';
import GroupsPage from '../tools/pages/GroupsPage';
import { AuthProvider } from '../context/AuthContext';
import ToolsLayout from '../tools/ToolsLayout';

const scrollIntoView = vi.fn();

beforeEach(() => {
  h.auth = {
    configured: true,
    loading: false,
    user: null,
    callbackError: null,
    signUp: vi.fn(),
    signIn: vi.fn(async () => ({ error: 'Invalid login credentials' })),
    signInWithProvider: vi.fn(),
    resendVerification: vi.fn(),
    resetPassword: vi.fn(),
    updatePassword: vi.fn(),
  };
  Element.prototype.scrollIntoView = scrollIntoView;
  scrollIntoView.mockClear();
});
afterEach(cleanup);

const wrap = (ui: React.ReactNode, path = '/') => render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);

describe('Signup errors (M43, m143, m142)', () => {
  it('shows a short password next to the button, announced, linked to the field and scrolled into view', () => {
    wrap(<Signup />);
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Create account' }).closest('form')!);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('at least 8 characters');
    // Inside the form, directly before the submit button, not above the card.
    expect(alert.closest('form')).not.toBeNull();
    const pw = screen.getByLabelText('Password');
    expect(pw).toHaveAttribute('aria-invalid', 'true');
    expect(pw.getAttribute('aria-describedby')).toBe(alert.parentElement!.id);
    expect(screen.getByLabelText('Confirm password')).not.toHaveAttribute('aria-invalid');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'instant' });
  });

  it('links an unticked terms box to its error', () => {
    wrap(<Signup />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'longenough1' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'longenough1' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Create account' }).closest('form')!);
    const box = screen.getByRole('checkbox');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').parentElement!.id);
  });

  it('gives password managers the right hints', () => {
    wrap(<Signup />);
    const email = screen.getByLabelText('Email');
    expect(email).toHaveAttribute('autocomplete', 'email');
    expect(email).toHaveAttribute('name', 'email');
    expect(email).toHaveAttribute('inputmode', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Password')).toHaveAttribute('name', 'password');
  });
});

describe('Login (m142, m143)', () => {
  it('has username and current-password hints', () => {
    wrap(<Login />);
    const email = screen.getByLabelText('Email');
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(email).toHaveAttribute('inputmode', 'email');
    expect(email).toHaveAttribute('name', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
  });

  it('links a failed sign-in to both fields', async () => {
    wrap(<Login />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'whatever1' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Sign in' }).closest('form')!);
    const alert = await screen.findByRole('alert');
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password').getAttribute('aria-describedby')).toBe(alert.parentElement!.id);
  });
});

describe('Reset password (m143)', () => {
  it('links a mismatch to the confirm field', () => {
    // A password account: one with no email provider gets the add-a-password link instead (m84).
    h.auth.user = { id: 'u', app_metadata: { providers: ['email'] } };
    wrap(<ResetPassword />);
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'longenough1' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'different12' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Save new password' }).closest('form')!);
    const confirm = screen.getByLabelText('Confirm new password');
    expect(confirm).toHaveAttribute('aria-invalid', 'true');
    expect(confirm.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').parentElement!.id);
    expect(screen.getByLabelText('New password')).not.toHaveAttribute('aria-invalid');
  });
});

describe('Show password (m121)', () => {
  it('is a keyboard-reachable toggle button with a pressed state', () => {
    wrap(<Login />);
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).not.toHaveAttribute('tabindex', '-1');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  });
});

describe('404 page (m122)', () => {
  it('uses the standard button shapes', () => {
    wrap(<NotFound />);
    expect(screen.getByRole('link', { name: 'Back to home' }).className).toMatch(/fx-btn-gold.*rounded-full/);
    expect(screen.getByRole('link', { name: 'Open the tools' }).className).toContain('fx-btn-ghost');
  });
});

describe('Unknown tool ids (m137)', () => {
  it('shows the not-found page instead of opening another tool', async () => {
    wrap(
      <Routes>
        <Route path="/tools/:toolId" element={<ToolRoute />} />
        <Route path="/tools" element={<h1>Choose a tool</h1>} />
      </Routes>,
      '/tools/retired-tool',
    );
    expect(await screen.findByText(/Error 404/)).toBeInTheDocument();
    expect(screen.queryByText('Choose a tool')).not.toBeInTheDocument();
  });
});

describe('Reference breadcrumb (m139)', () => {
  it('names the page Reference, not Tools', async () => {
    localStorage.clear();
    render(
      <MemoryRouter initialEntries={['/tools/reference']}>
        <AuthProvider>
          <Routes>
            <Route path="/tools" element={<ToolsLayout />}>
              <Route path=":toolId" element={<div>outlet</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    await screen.findByText('outlet');
    const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(crumbs.getByText('Reference')).toHaveAttribute('aria-current', 'page');
    expect(crumbs.queryByText('Tools')).not.toBeInTheDocument();
  });
});

describe('Careers launch pages (m140)', () => {
  const at = (path: string) =>
    wrap(
      <Routes>
        <Route element={<CareersAvailability />}>
          <Route path="/careers/*" element={<span />} />
        </Route>
      </Routes>,
      path,
    );

  it('gives Features, Comparisons and the landing page three different bodies', () => {
    const headings = ['/careers', '/careers/features', '/careers/compare'].map((p) => {
      at(p);
      const text = document.body.textContent;
      cleanup();
      return text;
    });
    expect(new Set(headings).size).toBe(3);
  });

  it('lists the real Careers features on the Features page', () => {
    at('/careers/features');
    expect(screen.getByText('Multi-source job search')).toBeInTheDocument();
  });
});

describe('Signed-out Groups (m141)', () => {
  it('explains Groups before asking for sign-in', () => {
    wrap(<GroupsPage />, '/tools/groups');
    expect(screen.getByText(/invite people with a code/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });
});
