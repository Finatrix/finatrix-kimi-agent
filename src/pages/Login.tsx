import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { safeInternalPath } from '../lib/safePath';
import AuthShell, {
  Field,
  PrimaryButton,
  Notice,
  FormError,
  OrDivider,
  SocialButton,
} from '../components/AuthShell';
import CaptchaCheck, { type CaptchaHandle } from '../components/CaptchaCheck';
import { authProviders, PROVIDER_LABEL, type OAuthProvider } from '../lib/authProviders';

/** Where a successful sign-in lands when nothing better was requested. */
const DEFAULT_DESTINATION = '/tools';

/**
 * The post-sign-in destination, taken from `?next=` when it is safe to honour.
 *
 * Restricted to same-site paths on purpose. `?next=https://evil.example` would
 * make this page an open redirector — a link that reads as finatrix.co, lands
 * on a real sign-in form, and forwards to somebody else's site the moment it
 * succeeds. The decision is `safeInternalPath`'s, which resolves the candidate
 * the way a browser will rather than testing its first two characters: `/\`,
 * `/<TAB>/` and `/<LF>/` are all the same attack written to survive a prefix
 * check. See src/lib/safePath.ts.
 */
function safeDestination(search: string): string {
  return safeInternalPath(new URLSearchParams(search).get('next'), DEFAULT_DESTINATION);
}

export default function Login() {
  const {
    signIn,
    signInWithProvider,
    resendVerification,
    resetPassword,
    configured,
    user,
    loading,
    callbackError,
  } = useAuth();
  const navigate = useNavigate();
  const { search } = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  // `?deleted=1` is where DeleteAccount lands after a successful deletion — the
  // one confirmation that the irreversible thing actually happened.
  const [info, setInfo] = useState<string | null>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('deleted') === '1'
      ? 'Your account and its data have been deleted.'
      : null,
  );
  const [busy, setBusy] = useState(false);
  // One check serves all three email actions: sign in, reset and resend.
  const captcha = useRef<CaptchaHandle>(null);

  const destination = safeDestination(search);

  /**
   * Anyone who reaches this page already signed in is sent on.
   *
   * Two flows land here holding a live session and neither can be told apart
   * from a normal visit by looking at the form: an email-confirmation link
   * (`emailRedirectTo` in `AuthContext.signUp`), and any ordinary navigation
   * back to /login by someone who never signed out. In both cases the browser
   * has a session and the page renders "Welcome back — sign in", which reads as
   * the sign-in having silently failed. Someone who has just confirmed their
   * address and been handed a working account is shown a login form for it;
   * most people then type their password again, and a fair number conclude
   * their new account does not work.
   *
   * `replace` so the back button returns to wherever they came from rather than
   * to a page that will immediately bounce them forward again.
   */
  useEffect(() => {
    if (!loading && user) navigate(destination, { replace: true });
  }, [loading, user, destination, navigate]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    const captchaToken = await captcha.current?.takeToken();
    const { error } = await signIn(email.trim(), password, captchaToken);
    setBusy(false);
    if (error) {
      setError(error);
      return;
    }
    navigate(destination, { replace: true });
  }

  async function onProvider(provider: OAuthProvider) {
    setError(null);
    setInfo(null);
    setBusy(true);
    const { error, closed } = await signInWithProvider(provider, destination);
    if (error) {
      setBusy(false);
      setError(error);
    } else if (closed) {
      // In an app: the sign-in browser was closed without finishing.
      setBusy(false);
    }
    // On success the browser redirects to the provider, so no further action here.
  }

  /**
   * Both secondary actions previously put their FAILURE into `info`, which
   * renders as a green success notice with `role="status"`. A rejected request
   * — rate-limited, unknown address, mail transport down — was therefore shown
   * in the colour and the ARIA role of a success, so a screen reader announced
   * a failure as a passive status update and everyone else read "sent" styling
   * around the words explaining that nothing had been sent.
   */
  async function onResend() {
    if (!email.trim()) return setError('Enter your email above first.');
    setError(null);
    setInfo(null);
    setBusy(true);
    const captchaToken = await captcha.current?.takeToken();
    const { error } = await resendVerification(email.trim(), captchaToken);
    setBusy(false);
    if (error) return setError(error);
    setInfo('Verification email sent. Check your inbox, including spam.');
  }

  async function onReset() {
    if (!email.trim()) return setError('Enter your email above first.');
    setError(null);
    setInfo(null);
    setBusy(true);
    const captchaToken = await captcha.current?.takeToken();
    const { error } = await resetPassword(email.trim(), captchaToken);
    setBusy(false);
    if (error) return setError(error);
    setInfo('Password reset link sent. It expires in an hour.');
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to access your tools and synced data on any device."
      footer={
        <>
          New here?{' '}
          <Link to="/signup" className="fx-prose-link">
            Create an account
          </Link>
        </>
      }
    >
      {!configured && (
        <Notice kind="error">
          The backend isn't configured yet. Add your Supabase keys (see SETUP.md) to
          enable real sign-in. You can still use the tools — data stays on this device.
        </Notice>
      )}
      {/* A link that GoTrue rejected on the way here — an expired confirmation
          token, a denied Google consent. It arrives as URL fragment parameters
          and nothing else reports it, so without this the page renders as an
          ordinary sign-in form and the failed link looks like a page that
          simply did nothing. */}
      {callbackError && !error && <Notice kind="error">{callbackError}</Notice>}
      {info && <Notice kind="success">{info}</Notice>}

      {authProviders().map((provider) => (
        <SocialButton
          key={provider}
          provider={provider}
          disabled={busy || !configured}
          onClick={() => onProvider(provider)}
        >
          {PROVIDER_LABEL[provider]}
        </SocialButton>
      ))}

      {/* No divider when there is nothing to divide from — an iOS build before
          Sign in with Apple is configured offers email alone (authProviders). */}
      {authProviders().length > 0 && <OrDivider label="or sign in with email" />}

      <form onSubmit={onSubmit}>
        <Field
          label="Email"
          type="email"
          name="email"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="username"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
        />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
        />
        <CaptchaCheck ref={captcha} />
        {error && <FormError id="login-error">{error}</FormError>}
        <PrimaryButton type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </PrimaryButton>
      </form>

      <div className="mt-3 flex items-center justify-between text-[14px] text-ink-2">
        <button
          type="button"
          onClick={onReset}
          disabled={busy || !configured}
          className="inline-flex min-h-[44px] items-center hover:text-ink transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Forgot password?
        </button>
        <button
          type="button"
          onClick={onResend}
          disabled={busy || !configured}
          className="inline-flex min-h-[44px] items-center hover:text-ink transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Resend verification
        </button>
      </div>
    </AuthShell>
  );
}
