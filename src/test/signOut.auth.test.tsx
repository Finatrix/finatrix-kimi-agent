import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * Signing out through AuthProvider (M20, M21): pending changes are saved while
 * the session can still save them, and anything that could not be saved is
 * only erased when the person says so.
 */

const h = vi.hoisted(() => ({
  order: [] as string[],
  backup: vi.fn(),
  clear: vi.fn(),
  refused: false,
  signOutError: null as null | { message: string },
  inProgress: [] as boolean[],
  emit: null as null | ((event: string, session: unknown) => void),
}));

vi.mock('../lib/supabaseConfig', () => ({
  isSupabaseConfigured: true,
  supabaseConfigError: '',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  PLACEHOLDER_URL: 'https://placeholder.supabase.co',
  PLACEHOLDER_KEY: 'public-anon-placeholder-key',
}));
vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabaseConfigError: '',
  supabase: {
    auth: {
      onAuthStateChange: (fn: (event: string, session: unknown) => void) => {
        h.emit = fn;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      getSession: async () => ({ data: { session: { user: { id: 'u1', email: 'a@test.invalid' } } }, error: null }),
      signOut: async (options?: { scope?: string }) => {
        if (options?.scope === 'local') {
          h.order.push('auth.signOut:local');
          h.emit?.('SIGNED_OUT', null);
          return { error: null };
        }
        h.order.push('auth.signOut');
        if (h.signOutError) return { error: h.signOutError };
        h.emit?.('SIGNED_OUT', null);
        return { error: null };
      },
    },
  },
}));
vi.mock('../tools/signOutFlow', () => ({
  backUpBeforeSignOut: h.backup,
  clearAccountFromDevice: h.clear,
  hasRefusedGroupChanges: () => h.refused,
  markSignOutInProgress: (active: boolean) => { h.inProgress.push(active); },
}));
vi.mock('../lib/analytics', () => ({ track: vi.fn(), trackPageView: vi.fn() }));

const { AuthProvider, useAuth } = await import('../context/AuthContext');

function Probe() {
  const { user, loading, signOut } = useAuth();
  const [result, setResult] = useState('');
  return (
    <>
      <p data-testid="state">{loading ? 'loading' : user ? `user:${user.id}` : 'anon'}</p>
      <button type="button" onClick={() => void signOut().then((done) => setResult(String(done)))}>Sign out</button>
      <button type="button" onClick={() => void signOut({ discardUnsynced: true }).then((done) => setResult(String(done)))}>Account deleted</button>
      <p data-testid="result">{result}</p>
    </>
  );
}

async function signedIn() {
  render(<AuthProvider><Probe /></AuthProvider>);
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('user:u1'));
}
const result = () => screen.getByTestId('result');

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('fx_has_session', '1');
  h.order = [];
  h.refused = false;
  h.signOutError = null;
  h.inProgress = [];
  h.backup.mockReset().mockImplementation(async (uid: string) => { h.order.push(`backup:${uid}`); return true; });
  h.clear.mockReset().mockImplementation(async () => { h.order.push('clear'); });
});
afterEach(cleanup);

describe('signing out', () => {
  it('saves pending changes first, then ends the session, then clears the device (M21)', async () => {
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.order).toEqual(['backup:u1', 'auth.signOut', 'clear']);
    expect(screen.getByTestId('state')).toHaveTextContent('anon');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks before erasing changes it could not save, and Cancel keeps everything (M20)', async () => {
    h.backup.mockImplementation(async (uid: string) => { h.order.push(`backup:${uid}`); return false; });
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    const dialog = await screen.findByRole('alertdialog', { name: /aren’t backed up/ });
    expect(dialog).toHaveTextContent(/would be lost/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(result()).toHaveTextContent('false'));
    expect(h.order).toEqual(['backup:u1']);
    expect(screen.getByTestId('state')).toHaveTextContent('user:u1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('puts focus on Cancel, the safe default', async () => {
    h.backup.mockResolvedValue(false);
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
  });

  it('explains that a group refused changes no backup can send', async () => {
    h.backup.mockResolvedValue(false);
    h.refused = true;
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/group refused some of your changes/);
  });

  it('offline, still ends the session on this device so the next launch is signed out', async () => {
    h.signOutError = { message: 'Failed to fetch' };
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.order).toEqual(['backup:u1', 'auth.signOut', 'auth.signOut:local', 'clear']);
  });

  it('tells the tools shell a sign-out is clearing the device, and when it is done', async () => {
    h.clear.mockImplementation(async () => { h.order.push(`clear:${h.inProgress.at(-1)}`); });
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.order).toContain('clear:true');
    expect(h.inProgress).toEqual([true, false]);
  });

  it('Escape is Cancel', async () => {
    h.backup.mockResolvedValue(false);
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(result()).toHaveTextContent('false'));
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('erases them only when the person chooses to', async () => {
    h.backup.mockImplementation(async (uid: string) => { h.order.push(`backup:${uid}`); return false; });
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and erase them' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.order).toEqual(['backup:u1', 'auth.signOut', 'clear']);
  });

  it('backs up again on request, and signs out once that works', async () => {
    h.backup.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Back up and sign out' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.backup).toHaveBeenCalledTimes(2);
    expect(h.clear).toHaveBeenCalled();
  });

  it('says so when the second backup fails too, and still lets them stay', async () => {
    h.backup.mockResolvedValue(false);
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Back up and sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Still couldn’t back up');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(result()).toHaveTextContent('false'));
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('after an account deletion, skips the backup and the question but still clears everything (m108)', async () => {
    await signedIn();
    fireEvent.click(screen.getByRole('button', { name: 'Account deleted' }));
    await waitFor(() => expect(result()).toHaveTextContent('true'));
    expect(h.order).toEqual(['auth.signOut', 'clear']);
  });
});
