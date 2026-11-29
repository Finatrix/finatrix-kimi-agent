import { isSupabaseConfigured, supabase } from './supabase';
import { invokeAuthed } from './functions';
import { nativePlatform } from '../native/platform';
import { loadPushDevice, savePushDevice } from './groupPushDevice';

/**
 * Group notifications: whether they can work here, and turning them on and off
 * for this phone. Opt-in only, from the Groups screen. Guide: docs/PUSH.md.
 *
 * Off unless every layer says yes: an installed app, built with push
 * configured, talking to a server that has the keys and the schedule on.
 * The server forgets a phone when its sign-in ends, so nothing here has to run
 * before a sign-out; `syncPush` tidies this phone up afterwards.
 */

const native = () => import('../native/push');

// One change at a time: a sign-out must not interleave with a registration.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

/** True only when a notification could really reach this phone. */
export async function pushAvailable(): Promise<boolean> {
  const platform = nativePlatform();
  if (!platform || !isSupabaseConfigured) return false;
  // The app's own check first: an app built without push asks the server nothing.
  if (!(await (await native()).pushConfigured())) return false;
  const { data } = await invokeAuthed<Partial<Record<'android' | 'ios', boolean>>>('group-push', { action: 'status' });
  return data?.[platform] === true;
}

async function storeOnServer(token: string, details: boolean): Promise<boolean> {
  const platform = nativePlatform();
  if (!platform) return false;
  const { error } = await supabase.rpc('register_push_device', {
    p_token: token, p_platform: platform, p_show_details: details,
  });
  return !error;
}

export type EnableResult = 'on' | 'denied' | 'failed';

/** From a tap on the switch: asks permission, registers, tells the server. */
export function enablePush(uid: string, details = false): Promise<EnableResult> {
  return inTurn(async () => {
    const push = await native();
    if ((await push.requestPushPermission()) !== 'granted') return 'denied';
    try {
      const token = await push.registerForPush();
      if (await storeOnServer(token, details)) {
        savePushDevice({ uid, token, details });
        return 'on';
      }
    } catch {
      /* No token, or no connection: left off below. */
    }
    await push.unregisterFromPush();
    return 'failed';
  });
}

/** False when the server couldn't be told, so it is still on. */
export function disablePush(): Promise<boolean> {
  return inTurn(async () => {
    const device = loadPushDevice();
    if (!device) return true;
    const { error } = await supabase.rpc('forget_push_device', { p_token: device.token });
    if (error) return false;
    await (await native()).unregisterFromPush();
    savePushDevice(null);
    return true;
  });
}

/** Allow or hide names and amounts in this phone's notifications. */
export function setPushDetails(details: boolean): Promise<boolean> {
  return inTurn(async () => {
    const device = loadPushDevice();
    if (!device || !(await storeOnServer(device.token, details))) return false;
    savePushDevice({ ...device, details });
    return true;
  });
}

/**
 * Run when the app learns who is signed in (`uid`, or null for nobody).
 *
 * Someone else, or nobody: this phone stops receiving and forgets the choice.
 * The same person: the token is fetched again (Google and Apple can change it)
 * and tied to the sign-in in use now.
 */
export function syncPush(uid: string | null): Promise<void> {
  return inTurn(async () => {
    const device = loadPushDevice();
    if (!device) return;
    const push = await native();
    if (device.uid !== uid) {
      await push.unregisterFromPush();
      savePushDevice(null);
      return;
    }
    if (!(await push.pushConfigured()) || (await push.pushPermission()) !== 'granted') return;
    try {
      const token = await push.registerForPush();
      if (!(await storeOnServer(token, device.details))) return;
      if (token !== device.token) await supabase.rpc('forget_push_device', { p_token: device.token });
      savePushDevice({ ...device, token });
    } catch {
      /* Offline: the next launch tries again. */
    }
  });
}
