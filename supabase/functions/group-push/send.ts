// Delivering one notification through Google (FCM HTTP v1, Android) or Apple
// (APNs, iOS). Web Crypto and fetch only: no push libraries.
//
// Secrets, all in edge-function secrets and never in an app:
//   FCM_SERVICE_ACCOUNT   the Firebase service-account key, the whole JSON file
//   APNS_KEY_ID           Key ID of an Apple Push Notifications key
//   APNS_TEAM_ID          10-character Team ID
//   APNS_PRIVATE_KEY      contents of that key's .p8 (PKCS#8 PEM)
// A platform with anything missing is off: its sender is null and nothing is
// sent to it.

import type { PushText } from './message.ts';

/** The app both stores know (capacitor.config.ts `appId`): APNs' topic. */
export const APNS_TOPIC = 'co.finatrix.app';
/** The Android notification channel the app creates (src/native/push.ts). */
export const ANDROID_CHANNEL = 'group_activity';
/** A notification this old is no longer news (the outbox keeps the same hour). */
const TTL_SECONDS = 3600;

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const APNS_HOSTS = ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'];

/** `gone`: the phone's token no longer exists, so forget it. */
export type SendResult = 'sent' | 'gone' | 'failed';

export type Sender = (token: string, message: PushText) => Promise<SendResult>;

export interface Senders { android: Sender | null; ios: Sender | null }

type Env = (name: string) => string | undefined;

function b64url(bytes: Uint8Array | string): string {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  let s = '';
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const bin = atob(pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, ''));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Secrets set from a shell often arrive with literal "\n" instead of breaks. */
const unescapeNewlines = (value: string) => value.replace(/\\n/g, '\n').trim();

async function signJwt(
  header: Record<string, string>, claims: Record<string, unknown>, pem: string,
  algorithm: RsaHashedImportParams | EcKeyImportParams, sign: AlgorithmIdentifier | EcdsaParams,
): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(pem), algorithm, false, ['sign']);
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(sign, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(signature))}`;
}

// ── Google ───────────────────────────────────────────────────────────────

export interface FcmConfig { projectId: string; clientEmail: string; privateKeyPem: string }

export function fcmConfig(env: Env): FcmConfig | null {
  const raw = env('FCM_SERVICE_ACCOUNT')?.trim();
  if (!raw) return null;
  try {
    const key = JSON.parse(raw) as { project_id?: unknown; client_email?: unknown; private_key?: unknown };
    if (typeof key.project_id !== 'string' || typeof key.client_email !== 'string' || typeof key.private_key !== 'string') return null;
    if (!/^[a-z0-9-]+$/.test(key.project_id) || !key.private_key.includes('PRIVATE KEY')) return null;
    return { projectId: key.project_id, clientEmail: key.client_email, privateKeyPem: unescapeNewlines(key.private_key) };
  } catch {
    return null;
  }
}

export function fcmSender(cfg: FcmConfig, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Sender {
  let cached: { token: string; until: number } | null = null;
  let pending: Promise<string> | null = null;

  async function newAccessToken(): Promise<string> {
    const seconds = Math.floor(now() / 1000);
    const assertion = await signJwt(
      { alg: 'RS256', typ: 'JWT' },
      { iss: cfg.clientEmail, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat: seconds, exp: seconds + 3600 },
      cfg.privateKeyPem,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      { name: 'RSASSA-PKCS1-v1_5' },
    );
    const res = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    const body = await res.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!res.ok || typeof body?.access_token !== 'string') throw new Error(`google token ${res.status}`);
    const lifetime = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    cached = { token: body.access_token, until: now() + (lifetime - 60) * 1000 };
    return cached.token;
  }

  // Many sends start at once: they share one token request.
  function accessToken(): Promise<string> {
    if (cached && cached.until > now()) return Promise.resolve(cached.token);
    pending ??= newAccessToken().finally(() => { pending = null; });
    return pending;
  }

  return async (token, message) => {
    const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${cfg.projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: message.title, body: message.body },
          data: { href: message.href },
          android: {
            ttl: `${TTL_SECONDS}s`,
            // PRIVATE: a phone set to hide sensitive content hides this too.
            notification: { channel_id: ANDROID_CHANNEL, visibility: 'PRIVATE' },
          },
        },
      }),
    });
    if (res.ok) return 'sent';
    const body = await res.json().catch(() => null) as { error?: { details?: Array<{ errorCode?: unknown }> } } | null;
    const code = body?.error?.details?.find((d) => typeof d.errorCode === 'string')?.errorCode;
    // Only the errors that are about this token. INVALID_ARGUMENT can also
    // mean a bad request of ours, which must not wipe everyone's phones.
    return code === 'UNREGISTERED' || code === 'SENDER_ID_MISMATCH' ? 'gone' : 'failed';
  };
}

// ── Apple ────────────────────────────────────────────────────────────────

export interface ApnsConfig { keyId: string; teamId: string; privateKeyPem: string }

export function apnsConfig(env: Env): ApnsConfig | null {
  const keyId = env('APNS_KEY_ID')?.trim();
  const teamId = env('APNS_TEAM_ID')?.trim();
  const privateKeyPem = unescapeNewlines(env('APNS_PRIVATE_KEY') ?? '');
  if (!keyId || !teamId || !privateKeyPem.includes('PRIVATE KEY')) return null;
  return { keyId, teamId, privateKeyPem };
}

export function apnsSender(cfg: ApnsConfig, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Sender {
  // Apple refuses a provider token renewed too often, and one over an hour old.
  let cached: { jwt: Promise<string>; until: number } | null = null;
  function providerToken(): Promise<string> {
    if (!cached || cached.until <= now()) {
      const jwt = signJwt(
        { alg: 'ES256', kid: cfg.keyId },
        { iss: cfg.teamId, iat: Math.floor(now() / 1000) },
        cfg.privateKeyPem,
        { name: 'ECDSA', namedCurve: 'P-256' },
        { name: 'ECDSA', hash: 'SHA-256' },
      );
      cached = { jwt, until: now() + 40 * 60 * 1000 };
      jwt.catch(() => { cached = null; });
    }
    return cached.jwt;
  }

  async function post(host: string, token: string, message: PushText): Promise<{ status: number; reason: string }> {
    const res = await fetchImpl(`${host}/3/device/${token}`, {
      method: 'POST',
      headers: {
        authorization: `bearer ${await providerToken()}`,
        'apns-topic': APNS_TOPIC,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(now() / 1000) + TTL_SECONDS),
      },
      body: JSON.stringify({
        aps: {
          alert: { title: message.title, body: message.body },
          sound: 'default',
          ...(message.groupId ? { 'thread-id': message.groupId } : {}),
        },
        href: message.href,
      }),
    });
    if (res.ok) {
      await res.body?.cancel();
      return { status: res.status, reason: '' };
    }
    const body = await res.json().catch(() => null) as { reason?: unknown } | null;
    return { status: res.status, reason: typeof body?.reason === 'string' ? body.reason : '' };
  }

  return async (token, message) => {
    if (!/^[0-9A-Fa-f]{32,200}$/.test(token)) return 'gone';
    let answer = await post(APNS_HOSTS[0]!, token, message);
    // A build run from Xcode gets a token only Apple's sandbox knows.
    const unknownToProduction = answer.status === 400 && answer.reason === 'BadDeviceToken';
    if (unknownToProduction) answer = await post(APNS_HOSTS[1]!, token, message);
    if (answer.status === 200) return 'sent';
    if (answer.status === 410) return 'gone';
    if (answer.status === 400 && (answer.reason === 'BadDeviceToken' || answer.reason === 'DeviceTokenNotForTopic')) return 'gone';
    return 'failed';
  };
}

/** What this deployment can send to. */
export function configuredSenders(env: Env, fetchImpl: typeof fetch = fetch): Senders {
  const google = fcmConfig(env);
  const apple = apnsConfig(env);
  return {
    android: google ? fcmSender(google, fetchImpl) : null,
    ios: apple ? apnsSender(apple, fetchImpl) : null,
  };
}
