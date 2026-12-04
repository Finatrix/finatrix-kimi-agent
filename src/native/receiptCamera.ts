import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { WIDGET_ADD_PATH } from '../tools/lib/widgetLinks';

/**
 * The Android receipt camera (`ReceiptCameraPlugin.java`).
 *
 * Android may end FinatriX while the camera app is in front, most often on a
 * phone short of memory. A photo taken through the web view's file input is
 * then lost with the page, and so is the half-entered expense. Taken through
 * this plugin instead, Capacitor keeps the call across the restart and hands
 * the photo back as `appRestoredResult`; the draft waits in localStorage, so
 * the add form can come back exactly as it was, photo included.
 */

const ReceiptCamera = registerPlugin<{
  takePhoto(): Promise<{ data?: string; mimeType?: string }>;
}>('FxReceiptCamera');

/** Device-only, never synced: the form as it was when the camera opened. */
export const RECEIPT_PENDING_KEY = 'fx_receipt_pending';
/** A draft older than this is stale; nobody is still waiting on that photo. */
const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

function remember(draft: unknown): void {
  try {
    localStorage.setItem(RECEIPT_PENDING_KEY, JSON.stringify({ draft, at: Date.now() }));
  } catch {
    /* Without storage the photo still comes back; only the draft would not. */
  }
}

function recall(): unknown {
  try {
    const raw = localStorage.getItem(RECEIPT_PENDING_KEY);
    localStorage.removeItem(RECEIPT_PENDING_KEY);
    const saved = raw ? JSON.parse(raw) as { draft?: unknown; at?: unknown } : null;
    return saved && typeof saved.at === 'number' && Date.now() - saved.at < PENDING_MAX_AGE_MS ? saved.draft ?? null : null;
  } catch {
    return null;
  }
}

/** The plugin's base64 JPEG as the File the receipt reader takes. */
export function photoFile(data: string, mimeType = 'image/jpeg'): File {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new File([bytes], `receipt.${mimeType === 'image/png' ? 'png' : 'jpg'}`, { type: mimeType });
}

/**
 * Open the camera with the form's draft saved first. Resolves null when the
 * person comes back without a photo; rejects when the camera could not open.
 */
export async function takeReceiptPhoto(draft: unknown): Promise<File | null> {
  remember(draft);
  try {
    const result = await ReceiptCamera.takePhoto();
    return result.data ? photoFile(result.data, result.mimeType) : null;
  } finally {
    try { localStorage.removeItem(RECEIPT_PENDING_KEY); } catch { /* nothing to clear */ }
  }
}

let restored: { draft: unknown; file: File | null } | null = null;

/**
 * Mounted once by the native bridge. A photo that arrives after a restart
 * reopens the add form (the widget's Add route), which takes it from here.
 */
export function listenForRestoredReceipt(navigate: (to: string) => void): () => void {
  const registration = App.addListener('appRestoredResult', (event) => {
    if (event.pluginId !== 'FxReceiptCamera' || event.methodName !== 'takePhoto') return;
    const data: unknown = event.success ? (event.data as { data?: unknown } | undefined)?.data : null;
    const mimeType: unknown = (event.data as { mimeType?: unknown } | undefined)?.mimeType;
    restored = {
      draft: recall(),
      file: typeof data === 'string' && data ? photoFile(data, typeof mimeType === 'string' ? mimeType : undefined) : null,
    };
    navigate(WIDGET_ADD_PATH);
  }).catch(() => undefined);
  return () => void registration.then((handle) => handle?.remove()).catch(() => {});
}

/** The draft and photo from before a restart, once. */
export function takeRestoredReceipt(): { draft: unknown; file: File | null } | null {
  const result = restored;
  restored = null;
  return result;
}
