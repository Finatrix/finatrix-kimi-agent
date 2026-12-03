import { APP_STORE_REVIEW_URL, APP_STORE_URL, BRAND_NAME, PLAY_STORE_URL } from '../shared/brand';
import { isIosApp, isNativeApp, PUBLIC_ORIGIN } from '../native/platform';

/**
 * Share FinatriX, and send people to rate it.
 *
 * Kept out of the website's critical path: the share plugin is imported only
 * inside the app, when someone taps Share.
 */

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

const SHARE_TITLE = `${BRAND_NAME}: budget and money plan`;
const SHARE_TEXT = 'I use FinatriX to plan my month: budget, spending and goals, with the working shown. No ads.';

/** The link worth sharing: the app's store page when in an app, else the website. */
export function shareUrl(): string {
  if (!isNativeApp()) return PUBLIC_ORIGIN;
  return isIosApp() ? APP_STORE_URL : PLAY_STORE_URL;
}

/** Where "Rate FinatriX" goes, or null in a browser where there is nothing to rate. */
export function rateUrl(): string | null {
  if (!isNativeApp()) return null;
  return isIosApp() ? APP_STORE_REVIEW_URL : PLAY_STORE_URL;
}

/** The pre-Clipboard-API route, which some WebViews still honour when the API refuses. */
function copyWithSelection(text: string): boolean {
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  field.style.pointerEvents = 'none';
  document.body.appendChild(field);
  try {
    field.select();
    field.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

/**
 * Put text on the clipboard. In the iPhone app this goes through the system
 * pasteboard: WKWebView's Clipboard API refuses once the tap that started a
 * share has been spent, which is exactly when the share fallback runs.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  if (isIosApp()) {
    const { copyNativeText } = await import('../native/files');
    if (await copyNativeText(text)) return true;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyWithSelection(text);
  }
}

function isAbort(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /abort|cancel/i.test(msg);
}

/**
 * Share a link through the phone's share sheet, or the browser's, and copy it
 * when neither exists. Used for FinatriX itself and for group invites.
 */
export async function shareLink({ title, text, url, dialogTitle }: {
  title: string; text: string; url: string; dialogTitle?: string;
}): Promise<ShareOutcome> {
  try {
    if (isIosApp()) {
      // FinatriX's own presenter (FileExportPlugin.swift): it finds the
      // screen's top view controller, logs why a sheet could not open, and
      // always settles, so a failure reaches the person as a message.
      const { shareNativeText } = await import('../native/files');
      return (await shareNativeText({ title, text, url })) ? 'shared' : 'cancelled';
    }
    if (isNativeApp()) {
      const { Share } = await import('@capacitor/share');
      await Share.share({ title, text, url, dialogTitle: dialogTitle ?? title });
      return 'shared';
    }
    if (typeof navigator.share === 'function') {
      await navigator.share({ title, text, url });
      return 'shared';
    }
  } catch (e) {
    if (isAbort(e)) return 'cancelled';
    // Any other failure falls through to copying the link.
  }
  return (await copyToClipboard(`${text} ${url}`)) ? 'copied' : 'failed';
}

export function shareApp(): Promise<ShareOutcome> {
  return shareLink({ title: SHARE_TITLE, text: SHARE_TEXT, url: shareUrl(), dialogTitle: 'Share FinatriX' });
}

export { copyToClipboard };

export function rateApp(): void {
  const url = rateUrl();
  if (url) window.open(url, '_system');
}
