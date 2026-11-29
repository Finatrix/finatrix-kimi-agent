import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { groupPushPath } from '../lib/groupPushDevice';
import { nativePlatform } from './platform';

/**
 * The apps' half of group notifications: Capacitor's official push plugin
 * (Firebase Cloud Messaging on Android, APNs on iOS), behind a switch.
 *
 * `FxPush` is the in-repo plugin that says whether THIS build can do push:
 *   android/app/src/main/java/co/finatrix/app/PushStatusPlugin.java
 *     (built with android/app/google-services.json)
 *   ios/App/App/FxPushPlugin.swift
 *     (FxPushEnabled in Info.plist, set together with the entitlement)
 * Without that, nothing here touches the push plugin: on Android, registering
 * without Firebase configured crashes the app. Switching on: docs/PUSH.md.
 *
 * Loaded only inside the native shells.
 */
interface FxPushPlugin {
  status(): Promise<{ configured: boolean }>;
}

const FxPush = registerPlugin<FxPushPlugin>('FxPush');

/** Matches `ANDROID_CHANNEL` in supabase/functions/group-push/send.ts. */
export const GROUP_CHANNEL = 'group_activity';
const REGISTER_TIMEOUT_MS = 20_000;

export type PushPermission = 'granted' | 'denied' | 'prompt';

/** False for any doubt, including an app build without the plugin. */
export async function pushConfigured(): Promise<boolean> {
  try {
    return (await FxPush.status()).configured === true;
  } catch {
    return false;
  }
}

function normalise(state: string): PushPermission {
  return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt';
}

export async function pushPermission(): Promise<PushPermission> {
  try {
    return normalise((await PushNotifications.checkPermissions()).receive);
  } catch {
    return 'denied';
  }
}

/** Shows the system prompt if it hasn't been answered. Only ever called from a tap. */
export async function requestPushPermission(): Promise<PushPermission> {
  try {
    return normalise((await PushNotifications.requestPermissions()).receive);
  } catch {
    return 'denied';
  }
}

/** Ask Google or Apple for this phone's token. Throws when it can't be had. */
export async function registerForPush(): Promise<string> {
  if (!(await pushConfigured())) throw new Error('push_not_configured');
  if (nativePlatform() === 'android') {
    await PushNotifications.createChannel({
      id: GROUP_CHANNEL,
      name: 'Group activity',
      description: 'New expenses, splits, settle-ups and goal savings in your groups',
      importance: 3,
      // Private: a phone set to hide sensitive content hides these too.
      visibility: 0,
    });
  }
  const handles: PluginListenerHandle[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let resolve!: (token: string) => void;
    let reject!: (reason: Error) => void;
    const answer = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
    handles.push(await PushNotifications.addListener('registration', (t) => resolve(t.value)));
    handles.push(await PushNotifications.addListener('registrationError', (e) => reject(new Error(e.error))));
    timer = setTimeout(() => reject(new Error('push_registration_timed_out')), REGISTER_TIMEOUT_MS);
    await PushNotifications.register();
    return await answer;
  } finally {
    clearTimeout(timer);
    for (const handle of handles) void handle.remove().catch(() => {});
  }
}

/** Stop this phone receiving: Android deletes its token, iOS unregisters. */
export async function unregisterFromPush(): Promise<void> {
  if (!(await pushConfigured())) return;
  try {
    await PushNotifications.unregister();
  } catch {
    /* The server has stopped sending anyway: it forgets a signed-out phone. */
  }
}

/** Open the group a tapped notification is about. Returns a disposer. */
export function listenForPushTaps(navigate: (to: string) => void): () => void {
  let disposed = false;
  let handle: PluginListenerHandle | undefined;
  void (async () => {
    if (!(await pushConfigured()) || disposed) return;
    // A tap that started the app is held by the plugin until this listens.
    const added = await PushNotifications.addListener('pushNotificationActionPerformed', (event) => {
      const path = groupPushPath(event.notification.data?.href);
      if (path) navigate(path);
    });
    if (disposed) void added.remove();
    else handle = added;
  })().catch(() => {});
  return () => {
    disposed = true;
    void handle?.remove().catch(() => {});
  };
}
