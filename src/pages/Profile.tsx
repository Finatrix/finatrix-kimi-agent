import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import AuthShell, { Field, PrimaryButton, Notice } from '../components/AuthShell';
import DeleteAccount from '../components/DeleteAccount';

export default function Profile() {
  const { user, loading, signOut, configured } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState(
    (user?.user_metadata?.full_name as string) || ''
  );
  const [syncedUid, setSyncedUid] = useState(user?.id);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Keep the editable name field in sync when the signed-in user changes.
  // Done during render (React's recommended "adjust state on prop change"
  // pattern) instead of in an effect — avoids a cascading re-render.
  if (user && user.id !== syncedUid) {
    setSyncedUid(user.id);
    setName((user.user_metadata?.full_name as string) || '');
  }

  useEffect(() => {
    if (!loading && !user && configured) navigate('/login');
  }, [loading, user, configured, navigate]);

  if (loading) {
    return (
      <AuthShell title="Loading…">
        <p className="text-[14px] text-ink-3">One moment.</p>
      </AuthShell>
    );
  }

  if (!user) {
    return (
      <AuthShell
        title="Your profile"
        subtitle="Sign in to view your account and synced data."
        footer={
          <Link to="/login" className="fx-prose-link">
            Go to sign in
          </Link>
        }
      >
        <Notice kind="info">You're browsing as a guest. Tools work, but data stays on this device only.</Notice>
        <Link to="/tools/all" className="fx-prose-link text-[14px]">
          ← Back to tools
        </Link>
      </AuthShell>
    );
  }

  async function saveName() {
    setBusy(true);
    setInfo(null);
    setError(null);
    const { error } = await supabase.auth.updateUser({ data: { full_name: name.trim() } });
    setBusy(false);
    if (error) setError(error.message || 'Could not save your changes. Please try again.');
    else setInfo('Profile updated.');
  }

  return (
    <AuthShell
      title="Your profile"
      subtitle="Manage your account. Your tool data is securely saved here and synced everywhere you sign in."
      footer={
        <Link to="/tools/all" className="fx-prose-link">
          ← Back to tools
        </Link>
      }
    >
      {info && <Notice kind="success">{info}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      <div className="mb-6">
        <span className="block font-mono text-[11px] uppercase tracking-[0.08em] text-ink-3 mb-2">
          Email
        </span>
        <div className="text-[15px] text-ink">{user.email}</div>
        <div className="mt-1 text-[12px] text-ink-2">
          {user.email_confirmed_at ? 'Verified' : 'Not verified yet'}
        </div>
      </div>

      <Field
        label="Display name"
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Your name"
      />
      <PrimaryButton onClick={saveName} disabled={busy}>
        {busy ? 'Saving…' : 'Save changes'}
      </PrimaryButton>

      <button
        onClick={() => {
          // Stays here if they chose to keep changes that could not be backed up.
          void signOut().then((done) => { if (done) navigate('/'); });
        }}
        className="mt-4 w-full rounded-full border border-hairline text-ink-3 hover:text-ink hover:border-hairline font-mono text-[12px] uppercase tracking-[0.08em] py-3.5 transition-colors"
      >
        Sign out
      </button>

      {/* Every account can be deleted, whatever its email (see confirmationPhrase). */}
      <DeleteAccount email={user.email} />
    </AuthShell>
  );
}
