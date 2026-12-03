import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Breadcrumb } from './Breadcrumb';
import AppearanceMenu from './AppearanceMenu';
import { Wordmark } from './Wordmark';
import type { OAuthProvider } from '../lib/authProviders';

export default function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="relative min-h-[calc(100dvh-var(--fx-safe-top))] w-full overflow-hidden bg-surface-base text-ink flex flex-col items-center justify-center px-6 py-16">
      {/* Ambient backdrop (cohesive with the landing) */}
      <div className="pointer-events-none absolute inset-0 z-0">
        <div className="absolute left-1/2 top-[-10%] h-[60vh] w-[60vh] -translate-x-1/2 rounded-full blur-[120px]" style={{ background: 'var(--hero-aurora)', opacity: 'var(--hero-aurora-opacity)' }} />
        <div className="absolute inset-0" style={{ backgroundImage: 'var(--hero-grid)', opacity: 'var(--hero-grid-opacity)', backgroundSize: '52px 52px', maskImage: 'radial-gradient(circle at 50% 30%, black 0%, transparent 70%)', WebkitMaskImage: 'radial-gradient(circle at 50% 30%, black 0%, transparent 70%)' }} />
      </div>

      {/* Persistent unified nav. In the apps `/` IS the tools dashboard, so
          "Home" would be a second "Tools"; "Tools" stays as the way out of a
          sign-in screen reached by a deep link with no history behind it. */}
      <nav className="absolute top-3 right-3 z-20 flex items-center gap-1" aria-label="Primary">
        <Link to="/" data-web-only className="fx-nav-text-link inline-flex">Home</Link>
        <Link to="/tools" className="fx-nav-text-link inline-flex">Tools</Link>
        <AppearanceMenu />
      </nav>

      <Link to="/" className="fx-nav-brand relative z-10 mb-7" aria-label="FinatriX home">
        <Wordmark logo={24} />
      </Link>

      <Breadcrumb current={title} className="relative z-10 mb-5 justify-center" />

      <div className="fx-glass relative z-10 w-full max-w-[430px] rounded-[22px] p-8 md:p-10">
        <h1 className="text-[27px] font-semibold tracking-[-0.025em] text-ink">{title}</h1>
        {subtitle && (
          <p className="mt-2.5 text-[14px] text-ink-2 leading-relaxed">{subtitle}</p>
        )}
        <div className="mt-8">{children}</div>
      </div>

      {footer && <div className="relative z-10 mt-6 text-[13px] text-ink-3">{footer}</div>}
    </div>
  );
}

export function Field({
  label,
  type,
  ...props
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const isPassword = type === 'password';
  const [show, setShow] = useState(false);
  return (
    <label className="block mb-5">
      <span className="block font-mono text-[11px] uppercase tracking-[0.08em] text-ink-3 mb-2">
        {label}
      </span>
      <div className="relative">
        <input
          {...props}
          type={isPassword ? (show ? 'text' : 'password') : type}
          className={`w-full bg-[var(--tile-bg)] border border-hairline focus:border-[#D4AF37] focus:bg-hairline-2 focus:ring-2 focus:ring-[#D4AF37]/20 rounded-xl outline-none text-[16px] text-ink px-4 py-3 transition-[border-color,background-color,box-shadow] duration-200 placeholder:text-ink-3 ${
            isPassword ? 'pr-12' : ''
          }`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label="Show password"
            aria-pressed={show}
            className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-3 hover:text-ink transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
              {show && <path d="M3 3l18 18" />}
            </svg>
          </button>
        )}
      </div>
    </label>
  );
}

export function PrimaryButton({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className="fx-btn-gold w-full text-[15px] min-h-[48px] rounded-full disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0 font-semibold"
    >
      {children}
    </button>
  );
}

export function OrDivider({ label = 'or' }: { label?: string }) {
  return (
    <div className="my-6 flex items-center gap-4">
      <span className="h-px flex-1 bg-hairline" />
      <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3">
        {label}
      </span>
      <span className="h-px flex-1 bg-hairline" />
    </div>
  );
}

export function SocialButton({
  provider,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { provider: OAuthProvider }) {
  return (
    <button
      type="button"
      {...props}
      className="w-full flex items-center justify-center gap-3 bg-[var(--tile-bg)] border border-hairline hover:border-[#D4AF37]/50 hover:bg-hairline-2 text-ink text-[14px] py-3 mb-3 rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {provider === 'apple' ? <AppleIcon /> : <GoogleIcon />}
      <span>{children}</span>
    </button>
  );
}

/**
 * Apple's mark, drawn in the current text colour.
 *
 * `currentColor` rather than a fixed black: Apple's own guidance is a black logo
 * on light and a white one on dark, and inheriting the button's ink gives exactly
 * that in both FinatriX themes without a second asset or a theme branch here.
 * The button around it matches the Google one in size, weight and placement,
 * which is what Guideline 4.8 means by an equivalent option.
 */
function AppleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
      <path d="M13.07 9.53c-.02-2.03 1.66-3.01 1.73-3.06-.94-1.38-2.41-1.57-2.93-1.59-1.25-.13-2.44.73-3.07.73-.63 0-1.61-.71-2.65-.69-1.36.02-2.62.79-3.32 2.01-1.42 2.46-.36 6.1 1.02 8.09.67.98 1.48 2.07 2.54 2.03 1.02-.04 1.4-.66 2.63-.66s1.58.66 2.65.64c1.09-.02 1.79-.99 2.46-1.98.78-1.13 1.1-2.23 1.11-2.29-.02-.01-2.13-.82-2.15-3.24ZM11.05 3.5c.56-.68.94-1.62.83-2.56-.81.03-1.79.54-2.37 1.21-.52.6-.97 1.56-.85 2.48.9.07 1.83-.46 2.39-1.13Z" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'error' | 'success';
  children: ReactNode;
}) {
  // Convey kind via a tinted border + wash; keep the message in primary ink so
  // it always clears contrast in both themes (coloured text on tint can fail AA).
  const tint =
    kind === 'error'
      ? 'border-[#E5484D]/50 bg-[#E5484D]/10'
      : kind === 'success'
        ? 'border-[#1FAE5A]/50 bg-[#1FAE5A]/10'
        : 'border-[#D4AF37]/45 bg-[#D4AF37]/10';
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`mb-5 border ${tint} rounded-xl px-4 py-3 text-[13px] leading-relaxed text-ink`}
    >
      {children}
    </div>
  );
}

/**
 * A form's error, shown where the person is looking: next to the submit button,
 * not at the top of the card where a phone has already scrolled past it.
 *
 * It announces itself (`role="alert"`) and, because the message can land off
 * screen on a short viewport, scrolls itself into view. The scroll is `instant`:
 * the page is `scroll-behavior: smooth`, and a smooth scroll is cancelled by the
 * iOS keyboard closing. Fields point at it with `aria-describedby={id}`.
 */
export function FormError({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [children]);
  return (
    <div ref={ref} id={id}>
      <Notice kind="error">{children}</Notice>
    </div>
  );
}
