/**
 * This phone's note that it asked for group notifications, and the check on
 * what a tapped one may open. Dependency-free on purpose: the app shell reads
 * both without pulling in the Supabase client or a native plugin.
 */

/**
 * Per device, and deliberately in none of the cloud-sync or reset lists
 * (cloudSync.ts, tools/lib/settings.ts): removing the note without telling
 * Apple or Google would leave notifications arriving with no switch showing
 * them on. `syncPush` (lib/groupPush.ts) removes it when the account does.
 */
export const PUSH_DEVICE_KEY = 'fx_push_device';

export interface PushDevice {
  /** The account that asked. Another account on this phone starts with it off. */
  uid: string;
  token: string;
  /** Names and amounts allowed in the notification text (off by default). */
  details: boolean;
}

export function loadPushDevice(): PushDevice | null {
  try {
    const raw = JSON.parse(localStorage.getItem(PUSH_DEVICE_KEY) ?? 'null') as Partial<PushDevice> | null;
    return raw && typeof raw.uid === 'string' && raw.uid && typeof raw.token === 'string' && raw.token
      ? { uid: raw.uid, token: raw.token, details: raw.details === true }
      : null;
  } catch {
    return null;
  }
}

export function savePushDevice(device: PushDevice | null): void {
  try {
    if (device) localStorage.setItem(PUSH_DEVICE_KEY, JSON.stringify(device));
    else localStorage.removeItem(PUSH_DEVICE_KEY);
  } catch {
    /* Storage refused: the switch reads as off next time, which is the safe way round. */
  }
}

const GROUP_PATH = /^\/tools\/groups(\?g=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

/** The in-app screen a notification asks to open, or null for anything else. */
export function groupPushPath(href: unknown): string | null {
  return typeof href === 'string' && GROUP_PATH.test(href) ? href : null;
}
