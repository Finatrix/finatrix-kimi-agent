import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PushCard } from '../tools/ui/groups/PushCard';
import { disablePush, enablePush, pushAvailable, setPushDetails, syncPush } from '../lib/groupPush';
import { groupPushPath, loadPushDevice, PUSH_DEVICE_KEY, savePushDevice } from '../lib/groupPushDevice';
import { listenForPushTaps } from '../native/push';
import { ACCOUNT_LOCAL_KEYS, SYNC_KEYS } from '../tools/cloudSync';
import { LOCAL_ONLY_KEYS } from '../tools/lib/settings';

/**
 * Group notifications (build step 3.9): off unless the app was built with push
 * AND the server says it can send, opt-in, and tidied up with the account. The
 * server half is checked by supabase/functions/_e2e/push.ts.
 */

const h = vi.hoisted(() => ({
  platform: 'android' as 'android' | 'ios' | null,
  configured: true,
  permission: 'granted',
  token: 'token-1',
  listeners: new Map<string, (e: unknown) => void>(),
  register: vi.fn(),
  unregister: vi.fn(),
  createChannel: vi.fn(),
  invoke: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../native/platform', async (original) => ({
  ...(await original<typeof import('../native/platform')>()),
  isNativeApp: () => h.platform !== null,
  nativePlatform: () => h.platform,
}));
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<typeof import('@capacitor/core')>()),
  registerPlugin: () => ({ status: async () => ({ configured: h.configured }) }),
}));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    register: h.register,
    unregister: h.unregister,
    createChannel: h.createChannel,
    checkPermissions: async () => ({ receive: h.permission }),
    requestPermissions: async () => ({ receive: h.permission }),
    addListener: async (name: string, fn: (e: unknown) => void) => {
      h.listeners.set(name, fn);
      return { remove: async () => { h.listeners.delete(name); } };
    },
  },
}));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { rpc: (...a: unknown[]) => h.rpc(...a) } }));
vi.mock('../lib/functions', () => ({ invokeAuthed: h.invoke }));

const GROUP = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  localStorage.clear();
  h.platform = 'android';
  h.configured = true;
  h.permission = 'granted';
  h.token = 'token-1';
  h.listeners.clear();
  h.register.mockReset().mockImplementation(async () => { h.listeners.get('registration')?.({ value: h.token }); });
  h.unregister.mockReset().mockResolvedValue(undefined);
  h.createChannel.mockReset().mockResolvedValue(undefined);
  h.invoke.mockReset().mockResolvedValue({ data: { android: true, ios: false }, error: null });
  h.rpc.mockReset().mockResolvedValue({ data: null, error: null });
});
afterEach(cleanup);

describe('dormant until every layer says yes', () => {
  it('asks the server nothing when the app was built without push, and never registers', async () => {
    h.configured = false;
    expect(await pushAvailable()).toBe(false);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(await enablePush('u1')).toBe('failed');
    expect(h.register).not.toHaveBeenCalled();
    expect(h.unregister).not.toHaveBeenCalled(); // on Android, that would crash too
    expect(h.rpc).not.toHaveBeenCalled();
    expect(loadPushDevice()).toBeNull();
  });

  it('is off in a browser', async () => {
    h.platform = null;
    expect(await pushAvailable()).toBe(false);
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('needs the server to say it can send to this platform', async () => {
    expect(await pushAvailable()).toBe(true);
    h.platform = 'ios';
    expect(await pushAvailable()).toBe(false);
    h.invoke.mockResolvedValue({ data: null, error: new Error('404') });
    h.platform = 'android';
    expect(await pushAvailable()).toBe(false);
  });

  it('shows no switch unless notifications can arrive', async () => {
    h.invoke.mockResolvedValue({ data: { android: false, ios: false }, error: null });
    const view = render(<PushCard uid="u1" />);
    await waitFor(() => expect(h.invoke).toHaveBeenCalled());
    expect(view.container).toBeEmptyDOMElement();
  });
});

/** The card has finished saving the last change. */
const idle = () => waitFor(() => expect(screen.getByRole('region', { name: 'Notifications' })).toHaveAttribute('aria-busy', 'false'));

describe('opting in and out', () => {
  it('registers only when asked, with names and amounts hidden by default', async () => {
    expect(await enablePush('u1')).toBe('on');
    expect(h.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'group_activity', visibility: 0 }));
    expect(h.rpc).toHaveBeenCalledWith('register_push_device', { p_token: 'token-1', p_platform: 'android', p_show_details: false });
    expect(loadPushDevice()).toEqual({ uid: 'u1', token: 'token-1', details: false });
  });

  it('stays off when the phone refuses permission', async () => {
    h.permission = 'denied';
    expect(await enablePush('u1')).toBe('denied');
    expect(h.register).not.toHaveBeenCalled();
    expect(loadPushDevice()).toBeNull();
  });

  it('stays off, and releases the token, when the server cannot store it', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'offline' } });
    expect(await enablePush('u1')).toBe('failed');
    expect(h.unregister).toHaveBeenCalled();
    expect(loadPushDevice()).toBeNull();
  });

  it('turns off on the server first, and says so when it could not', async () => {
    await enablePush('u1');
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
    expect(await disablePush()).toBe(false);
    expect(loadPushDevice()).not.toBeNull();
    expect(await disablePush()).toBe(true);
    expect(h.rpc).toHaveBeenLastCalledWith('forget_push_device', { p_token: 'token-1' });
    expect(h.unregister).toHaveBeenCalled();
    expect(loadPushDevice()).toBeNull();
  });

  it('is turned on, set and turned off from the Groups card', async () => {
    render(<PushCard uid="u1" />);
    const main = await screen.findByRole('checkbox', { name: 'Tell me about group activity' });
    expect(screen.queryByRole('checkbox', { name: 'Show names and amounts' })).toBeNull();
    fireEvent.click(main);
    const details = await screen.findByRole('checkbox', { name: 'Show names and amounts' });
    expect(details).not.toBeChecked();
    await idle();
    fireEvent.click(details);
    await waitFor(() => expect(loadPushDevice()?.details).toBe(true));
    await idle();
    fireEvent.click(main);
    await waitFor(() => expect(loadPushDevice()).toBeNull());
  });

  it('explains a refused permission', async () => {
    h.permission = 'denied';
    render(<PushCard uid="u1" />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Tell me about group activity' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/phone’s settings/));
  });

  it('keeps the details choice only if the server took it', async () => {
    await enablePush('u1');
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
    expect(await setPushDetails(true)).toBe(false);
    expect(loadPushDevice()?.details).toBe(false);
  });
});

describe('following the account', () => {
  it.each([['signing out', null], ['another account signing in', 'u2']])('stops on %s', async (_, uid) => {
    await enablePush('u1');
    h.rpc.mockClear();
    h.register.mockClear();
    await syncPush(uid);
    expect(h.unregister).toHaveBeenCalled();
    expect(h.register).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
    expect(loadPushDevice()).toBeNull();
  });

  it('renews the token for the same person and drops the old one', async () => {
    await enablePush('u1', true);
    h.token = 'token-2';
    await syncPush('u1');
    expect(h.rpc).toHaveBeenCalledWith('register_push_device', { p_token: 'token-2', p_platform: 'android', p_show_details: true });
    expect(h.rpc).toHaveBeenLastCalledWith('forget_push_device', { p_token: 'token-1' });
    expect(loadPushDevice()).toEqual({ uid: 'u1', token: 'token-2', details: true });
  });

  it('does nothing at all on a phone that never turned it on', async () => {
    await syncPush(null);
    await syncPush('u1');
    expect(h.register).not.toHaveBeenCalled();
    expect(h.unregister).not.toHaveBeenCalled();
  });

  it('keeps its note out of sync, backups and account clean-up, which cannot unregister', () => {
    for (const list of [SYNC_KEYS, ACCOUNT_LOCAL_KEYS, LOCAL_ONLY_KEYS]) expect(list).not.toContain(PUSH_DEVICE_KEY);
  });

  it('ignores a damaged note', () => {
    localStorage.setItem(PUSH_DEVICE_KEY, '{"uid":1}');
    expect(loadPushDevice()).toBeNull();
    localStorage.setItem(PUSH_DEVICE_KEY, 'nonsense');
    expect(loadPushDevice()).toBeNull();
    savePushDevice(null);
    expect(localStorage.getItem(PUSH_DEVICE_KEY)).toBeNull();
  });
});

describe('tapping a notification', () => {
  it('opens only a group screen', () => {
    expect(groupPushPath(`/tools/groups?g=${GROUP}`)).toBe(`/tools/groups?g=${GROUP}`);
    expect(groupPushPath('/tools/groups')).toBe('/tools/groups');
    for (const bad of ['/tools/expenses', 'https://evil.example/tools/groups', '//evil.example', `/tools/groups?g=${GROUP}&join=x`, 7, undefined]) {
      expect(groupPushPath(bad)).toBeNull();
    }
  });

  it('navigates from the tap', async () => {
    const navigate = vi.fn();
    const stop = listenForPushTaps(navigate);
    await waitFor(() => expect(h.listeners.has('pushNotificationActionPerformed')).toBe(true));
    h.listeners.get('pushNotificationActionPerformed')!({ notification: { data: { href: `/tools/groups?g=${GROUP}` } } });
    h.listeners.get('pushNotificationActionPerformed')!({ notification: { data: { href: '/login' } } });
    expect(navigate.mock.calls).toEqual([[`/tools/groups?g=${GROUP}`]]);
    stop();
  });

  it('listens for nothing in a build without push', async () => {
    h.configured = false;
    listenForPushTaps(vi.fn())();
    await Promise.resolve();
    expect(h.listeners.size).toBe(0);
  });
});

describe('native wiring, switched off as committed', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

  it('registers the status plugin on both platforms', () => {
    expect(read('android/app/src/main/java/co/finatrix/app/MainActivity.java')).toContain('registerPlugin(PushStatusPlugin.class)');
    expect(read('android/app/src/main/java/co/finatrix/app/PushStatusPlugin.java')).toContain('@CapacitorPlugin(name = "FxPush")');
    expect(read('ios/App/App/ViewController.swift')).toContain('registerPluginInstance(FxPushPlugin())');
    expect(read('ios/App/App/FxPushPlugin.swift')).toContain('jsName = "FxPush"');
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).toContain('FxPushPlugin.swift in Sources');
    expect(read('src/native/push.ts')).toContain("registerPlugin<FxPushPlugin>('FxPush')");
  });

  it('moves the two iOS switches together, so an app never asks for a token it cannot get', () => {
    const enabled = /<key>FxPushEnabled<\/key>\s*<true\/>/.test(read('ios/App/App/Info.plist'));
    expect(read('ios/App/App/Info.plist')).toMatch(/<key>FxPushEnabled<\/key>\s*<(true|false)\/>/);
    // Off as built: the entitlement would fail signing until the App ID has the capability (docs/PUSH.md).
    expect(read('ios/App/App/App.entitlements').includes('<key>aps-environment</key>')).toBe(enabled);
    expect(read('ios/App/App/AppDelegate.swift')).toContain('.capacitorDidRegisterForRemoteNotifications');
  });

  it('makes no Android token on its own, and keeps Firebase files out of git', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toMatch(/firebase_messaging_auto_init_enabled"\s+android:value="false"/);
    expect(manifest).toContain('android:value="group_activity"');
    expect(read('supabase/functions/group-push/send.ts')).toContain("ANDROID_CHANNEL = 'group_activity'");
    expect(read('android/app/build.gradle')).toContain("file('google-services.json')");
    for (const f of ['.gitignore', 'android/.gitignore']) expect(read(f)).toMatch(/^google-services\.json$/m);
  });

  it('deploys the function without a gateway check and leaves SQL to the owner', () => {
    expect(read('.github/workflows/deploy.yml')).toMatch(/functions deploy group-push --no-verify-jwt/);
    const verifier = read('scripts/verify-deployment.mjs');
    // Requiring the tables before the owner runs the SQL would stop every deploy.
    expect(verifier.match(/REQUIRED_RELATIONS = \[[\s\S]*?\];/)![0]).not.toContain('push_devices');
  });
});
