import { publicLinkOrigin } from '../native/platform';

/**
 * The bot check on the email sign-up, sign-in, password-reset and
 * resend-verification forms: Cloudflare Turnstile, verified by Supabase.
 *
 * The whole feature is dormant until a build has `VITE_TURNSTILE_SITE_KEY`.
 * Activation order, and why Supabase enforcement must wait for the apps, is in
 * docs/TURNSTILE.md.
 */

/** How long a submit waits for a check that is still running before going without. */
export const CAPTCHA_WAIT_MS = 8000;

/** The public site key, or '' when the check is switched off. */
export function turnstileSiteKey(): string {
  return (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '').trim();
}

/** The origin that serves /turnstile-frame: this site, or finatrix.co from an app. */
export const captchaFrameOrigin = publicLinkOrigin;

export function captchaFrameUrl(options: {
  siteKey: string;
  theme: 'light' | 'dark';
  compact: boolean;
}): string {
  const query = new URLSearchParams({
    sitekey: options.siteKey,
    parent: window.location.origin,
    theme: options.theme,
    size: options.compact ? 'compact' : 'flexible',
  });
  return `${captchaFrameOrigin()}/turnstile-frame?${query}`;
}

export type CaptchaMessage =
  | { type: 'token'; token: string }
  | { type: 'ready' | 'expired' | 'error' | 'unavailable' };

/** A message from OUR frame, or null for anything else that reaches `window`. */
export function readCaptchaMessage(
  event: MessageEvent,
  frame: Window | null | undefined,
): CaptchaMessage | null {
  if (!frame || event.source !== frame || event.origin !== captchaFrameOrigin()) return null;
  const data = event.data as { source?: unknown; type?: unknown; token?: unknown } | null;
  if (!data || data.source !== 'fx-turnstile') return null;
  switch (data.type) {
    case 'token':
      return typeof data.token === 'string' && data.token ? { type: 'token', token: data.token } : null;
    case 'ready':
    case 'expired':
    case 'error':
    case 'unavailable':
      return { type: data.type };
    default:
      return null;
  }
}
