import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { track } from '../lib/analytics';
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

const ERROR_ID = 'signup-error';

export default function Signup() {
  const { signUp, signInWithProvider, configured } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Which field a client-side error is about, so it can be linked to it. */
  const [errorField, setErrorField] = useState<'password' | 'confirm' | 'agreed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const captcha = useRef<CaptchaHandle>(null);

  /**
   * Reaching the form is the top of the funnel.
   *
   * Emitted on mount rather than on first keystroke: the number worth knowing
   * is how many people who ARRIVE here finish, and measuring from first
   * keystroke would silently exclude everyone who took one look and left —
   * which is exactly the population a sign-up flow needs to hear about. The
   * event carries no identifier of any kind; it is a counter.
   */
  useEffect(() => {
    track('signup_started');
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setErrorField(null);
    const fail = (message: string, field: typeof errorField = null) => {
      setErrorField(field);
      setError(message);
    };
    if (password.length < 8) return fail('Password must be at least 8 characters.', 'password');
    if (password !== confirm) return fail('Passwords do not match.', 'confirm');
    if (!agreed)
      return fail('Please accept the Terms & Conditions and Privacy Policy to continue.', 'agreed');
    setBusy(true);
    const captchaToken = await captcha.current?.takeToken();
    const { error, needsConfirmation } = await signUp(
      email.trim(),
      password,
      name.trim(),
      captchaToken,
    );
    setBusy(false);
    if (error) return fail(error);
    // The account now exists. `step` distinguishes the two endings, because they
    // are very different outcomes: an unconfirmed account still has an email to
    // survive, and conflating them hides every sign-up lost to a spam folder.
    track('signup_completed', {
      kind: 'email',
      step: needsConfirmation ? 'awaiting_confirmation' : 'active',
    });
    if (needsConfirmation) {
      setDone(true);
    } else {
      navigate('/tools');
    }
  }

  async function onProvider(provider: OAuthProvider) {
    setError(null);
    setErrorField(null);
    if (!agreed) {
      setErrorField('agreed');
      return setError('Please accept the Terms & Conditions and Privacy Policy to continue.');
    }
    setBusy(true);
    const { error, closed } = await signInWithProvider(provider);
    if (error) {
      setBusy(false);
      setError(error);
    } else if (closed) {
      // In an app: the sign-in browser was closed without finishing.
      setBusy(false);
    }
    // On success the browser redirects to the provider, so there is no
    // `signup_completed` to send from here — the account is created on the way
    // back. It is emitted by the OAuth landing instead (see AuthContext's
    // session restore), not faked here for a redirect that may never return.
  }

  if (done) {
    return (
      <AuthShell
        title="Verify your email"
        subtitle="We've sent a confirmation link to your inbox."
        footer={
          <Link to="/login" className="fx-prose-link">
            Back to sign in
          </Link>
        }
      >
        <Notice kind="success">
          Check <strong>{email}</strong> and click the verification link to activate your
          account. After verifying, sign in to start using your synced tools.
        </Notice>
        <p className="text-[13px] text-ink-3 leading-relaxed">
          Didn't get it? Check spam, or use “Resend verification” on the sign-in page.
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Free. Your budgets, expenses and plans save to your profile and follow you across devices."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="fx-prose-link">
            Sign in
          </Link>
        </>
      }
    >
      {!configured && (
        <Notice kind="error">
          The backend isn't configured yet. Add your Supabase keys (see SETUP.md) to enable
          real accounts.
        </Notice>
      )}

      <form onSubmit={onSubmit}>
        <Field
          label="Full name"
          type="text"
          name="name"
          autoComplete="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Aarav Sharma"
        />
        <Field
          label="Email"
          type="email"
          name="email"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
        />
        <Field
          label="Password"
          type="password"
          name="password"
          autoComplete="new-password"
          aria-invalid={errorField === 'password' || undefined}
          aria-describedby={error && errorField === 'password' ? ERROR_ID : undefined}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 8 characters"
        />
        <Field
          label="Confirm password"
          type="password"
          name="confirm-password"
          autoComplete="new-password"
          aria-invalid={errorField === 'confirm' || undefined}
          aria-describedby={error && errorField === 'confirm' ? ERROR_ID : undefined}
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Re-enter password"
        />

        <label className="flex items-start gap-3 mb-6 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            aria-invalid={errorField === 'agreed' || undefined}
          aria-describedby={error && errorField === 'agreed' ? ERROR_ID : undefined}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[#D4AF37] cursor-pointer"
          />
          <span className="text-[13px] text-ink-3 leading-relaxed">
            I agree to the{' '}
            <Link
              to="/terms"
              target="_blank"
              rel="noopener noreferrer"
              className="fx-prose-link"
            >
              Terms &amp; Conditions
            </Link>{' '}
            and{' '}
            <Link
              to="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="fx-prose-link"
            >
              Privacy Policy
            </Link>
            , and understand FinatriX is for education only and not financial advice.
          </span>
        </label>

        <CaptchaCheck ref={captcha} />

        {error && <FormError id={ERROR_ID}>{error}</FormError>}

        <PrimaryButton type="submit" disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </PrimaryButton>
      </form>

      {authProviders().length > 0 && <OrDivider label="or sign up with" />}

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
    </AuthShell>
  );
}
