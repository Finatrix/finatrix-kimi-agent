import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';

/**
 * The tools shell opening with no session for an account that was signed in
 * here (it expired, or ended in another tab). Changes that never reached the
 * account must not be erased on the way (M20); otherwise the account leaves
 * this device through the same clean-up as any sign-out (M22).
 */

const h = vi.hoisted(() => ({ unsynced: false, signingOut: false, clear: vi.fn(async () => {}) }));

vi.mock('../context/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../context/AuthContext')>()),
  useAuth: () => ({
    user: null, session: null, loading: false, configured: true,
    signUp: vi.fn(), signIn: vi.fn(), signInWithProvider: vi.fn(),
    signOut: vi.fn(), resendVerification: vi.fn(), resetPassword: vi.fn(),
  }),
}));
vi.mock('../tools/cloudSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tools/cloudSync')>()),
  getLastUid: () => 'user-a',
}));
vi.mock('../tools/signOutFlow', () => ({
  hasUnsyncedChanges: (uid: string) => uid === 'user-a' && h.unsynced,
  clearAccountFromDevice: h.clear,
  signOutInProgress: () => h.signingOut,
}));

import ToolsLayout from '../tools/ToolsLayout';

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/tools/budget']}>
      <Routes>
        <Route path="/tools" element={<ToolsLayout />}>
          <Route path=":toolId" element={<div>tool-outlet-content</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  h.clear.mockClear();
  h.signingOut = false;
});
afterEach(cleanup);

describe('Tools shell — a session that ended elsewhere', () => {
  it('keeps changes that were never saved, and says how to save them', async () => {
    h.unsynced = true;
    renderShell();
    expect(await screen.findByText(/signed out before some changes were saved/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', '/login');
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('otherwise clears the account from this device, widget and reminders included', async () => {
    h.unsynced = false;
    renderShell();
    await waitFor(() => expect(h.clear).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/signed out before some changes were saved/)).toBeNull();
  });

  it('leaves a sign-out from this app to that flow, even when the person chose to erase changes', async () => {
    h.unsynced = true;
    h.signingOut = true;
    renderShell();
    expect(await screen.findByText('tool-outlet-content')).toBeInTheDocument();
    expect(screen.queryByText(/signed out before some changes were saved/)).toBeNull();
    expect(h.clear).not.toHaveBeenCalled();
  });
});
