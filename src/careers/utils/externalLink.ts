/**
 * Links that leave FinatriX (company sites, apply pages, receipts).
 *
 * A stored value like `acme.com/careers` is a *relative* href: the browser
 * resolves it against FinatriX and opens the app instead of the company. Every
 * external link in Careers goes through `externalHref`, which adds https:// to a
 * bare host and refuses anything that is not http(s).
 */
import { safeHttpUrl } from '../../lib/sanitize';
import { isNativeApp } from '../../native/platform';

const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WEB_SCHEME = /^https?:\/\//i;

/** An https/http URL, or '' when the value is empty, not a web address, or another scheme. */
export function externalHref(input: unknown): string {
  if (typeof input !== 'string') return '';
  const raw = input.trim();
  if (!raw) return '';
  if (WEB_SCHEME.test(raw)) return safeHttpUrl(raw);
  if (raw.startsWith('//')) return safeHttpUrl(`https:${raw}`);
  // `acme.com:8080/x` looks like a scheme but is a host and port.
  if (ANY_SCHEME.test(raw) && !/^[^/:]+\.[^/:]+:\d+(\/|$)/.test(raw)) return '';
  const url = safeHttpUrl(`https://${raw}`);
  if (!url) return '';
  try {
    const host = new URL(url).hostname;
    // A bare word ("Website", "N/A") is not an address.
    return host.includes('.') ? url : '';
  } catch {
    return '';
  }
}

/**
 * Open an external page. Resolves true once something opened, false when it
 * could not (bad link, blocked popup, native browser failed).
 *
 * In the phone apps `window.open` does nothing, so the page goes through the
 * native in-app browser, the way every other external link in the app opens.
 */
export async function openExternal(input: unknown): Promise<boolean> {
  const url = externalHref(input);
  if (!url) return false;
  if (isNativeApp()) {
    try {
      const { openInAppBrowser } = await import('../../native/bridge');
      await openInAppBrowser(url);
      return true;
    } catch {
      return false;
    }
  }
  // No 'noopener' feature: it makes window.open return null even on success,
  // which would hide a blocked popup. Sever the opener by hand instead.
  const win = window.open(url, '_blank');
  if (!win) return false;
  try { win.opener = null; } catch { /* cross-origin already */ }
  return true;
}
