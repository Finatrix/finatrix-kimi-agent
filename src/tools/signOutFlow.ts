import { isNativeApp, nativePlatform } from '../native/platform';
import {
  clearSyncedLocal, hasPendingCloudChanges, pushLocalToCloud, recordPendingCloudChange, resetSyncVersion, setLastUid,
} from './cloudSync';
import { CURRENCIES } from './lib/format';
import { loadOutbox } from './lib/groups';
import { store } from './lib/storage';
import { takeWatchExpenses } from './lib/useWatchSync';
import { signedOutWatchContext } from './lib/watchData';
import { signedOutWidgetPayload } from './lib/widgetData';

/**
 * Signing out, in one place. Every way out (the account menu, Profile, All
 * tools, the command palette, Careers, deleting the account) goes through
 * `AuthContext.signOut`, which runs these in order:
 *
 *  1. `backUpBeforeSignOut` while the session can still save;
 *  2. if anything could not be saved, it asks: back up again, erase, or stay;
 *  3. it ends the session, then `clearAccountFromDevice`.
 *
 * The tools shell also calls `clearAccountFromDevice` when a session ended
 * some other way (expired, or signed out in another tab) and nothing is
 * waiting to be saved.
 */

/** How long a sign-out waits on the backup before asking. The saves carry on regardless. */
export const BACKUP_WAIT_MS = 10_000;

/**
 * Has this account changed anything on this device that the server does not
 * have yet: finance data, or group changes still queued (refused ones too,
 * since signing out would erase them)?
 */
export function hasUnsyncedChanges(userId: string): boolean {
  return hasPendingCloudChanges(userId) || loadOutbox().some((op) => op.uid === userId);
}

/** Group changes a group refused for good: no backup can send them. */
export function hasRefusedGroupChanges(userId: string): boolean {
  return loadOutbox().some((op) => op.uid === userId && !!op.refused);
}

/**
 * Set while `AuthContext.signOut` ends the session and clears the device, so
 * the tools shell, seeing the session end, leaves the clearing to it rather
 * than holding changes the person chose to erase.
 */
let signingOut = false;
export function signOutInProgress(): boolean {
  return signingOut;
}
export function markSignOutInProgress(active: boolean): void {
  signingOut = active;
}

/**
 * Save this account's changes while it is still signed in: expenses the watch
 * handed over, the finance data, then queued group changes. Resolves true when
 * nothing is left unsaved. Never throws.
 */
export async function backUpBeforeSignOut(userId: string): Promise<boolean> {
  // An expense still in the watch's inbox belongs to this account. Taken in
  // now, it is saved with the rest; left there, the next account would get it.
  if (nativePlatform() && (await takeWatchExpenses()) > 0) recordPendingCloudChange(userId, 'fx_expenses');
  if (!hasUnsyncedChanges(userId)) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((resolve) => { timer = setTimeout(resolve, BACKUP_WAIT_MS); });
  const work = (async () => {
    if (hasPendingCloudChanges(userId)) await pushLocalToCloud(userId);
    if (loadOutbox().some((op) => op.uid === userId && !op.refused)) {
      const { flushGroupOutbox } = await import('./lib/groupsApi');
      await flushGroupOutbox();
    }
  })().catch(() => {});
  await Promise.race([work, waited]);
  clearTimeout(timer);
  return !hasUnsyncedChanges(userId);
}

/**
 * Remove the signed-out account from this device: its finance data and
 * account-only records, and what it left outside the app: the home-screen
 * widget, the watch and the reminders planned from its records. Run after the
 * session has ended, so nothing cleared here can be uploaded as an edit.
 * Never throws.
 */
export async function clearAccountFromDevice(): Promise<void> {
  const code = store.get('fx_currency', 'INR') || 'INR';
  const currency = CURRENCIES[code] ? code : 'INR';
  clearSyncedLocal();
  setLastUid(null);
  resetSyncVersion();

  const native: Array<Promise<unknown>> = [];
  if (isNativeApp()) {
    native.push(import('../native/widget').then((m) => m.publishWidget(signedOutWidgetPayload(currency))));
    native.push(import('../native/reminders').then((m) => m.scheduleReminders([])));
  }
  if (nativePlatform()) {
    native.push(import('../native/watch').then((m) => m.publishWatch(signedOutWatchContext(currency))));
  }
  await Promise.all(native.map((step) => step.catch(() => {})));
}
