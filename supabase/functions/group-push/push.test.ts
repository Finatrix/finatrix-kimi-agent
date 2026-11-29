// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { composePush, type PushEvent } from './message.ts';
import { apnsConfig, apnsSender, configuredSenders, fcmConfig, fcmSender } from './send.ts';

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';

const full: PushEvent = {
  group_id: G1, kind: 'expense', group_name: 'Rao family', emoji: '🏡', currency: 'INR',
  actor: 'Asha', amount: '125000.50',
};
const settle: PushEvent = { ...full, kind: 'settlement', from_name: 'Bala', to_name: 'Asha', amount: '45.00' };

describe('composePush', () => {
  it('keeps every name, amount and group name out when details are hidden, even if sent them', () => {
    for (const events of [[full], [settle], [full, settle], [full, { ...settle, group_id: G2 }]]) {
      const text = composePush(events, false);
      expect(`${text.title} ${text.body}`).not.toMatch(/Asha|Bala|Rao|🏡|125|45|₹/);
      expect(text.title).toBe('FinatriX');
    }
  });

  it('says what happened, without figures, for each kind', () => {
    const body = (kind: PushEvent['kind']) => composePush([{ group_id: G1, kind }], false).body;
    expect(body('expense')).toBe('New expense in one of your groups.');
    expect(body('split')).toBe('New split in one of your groups.');
    expect(body('settlement')).toBe('A payment was recorded in one of your groups.');
    expect(body('goal')).toBe('Savings were added to a group goal.');
  });

  it('writes the group, the person and the exact amount when allowed', () => {
    expect(composePush([full], true)).toEqual({
      title: '🏡 Rao family', body: 'Asha added ₹1,25,000.50.', href: `/tools/groups?g=${G1}`, groupId: G1,
    });
    expect(composePush([settle], true).body).toBe('Bala paid Asha ₹45.');
    expect(composePush([{ ...full, kind: 'goal', saver: 'Asha', goal_name: 'Goa holiday', amount: '500.00', currency: 'USD' }], true).body)
      .toBe('Asha added $500 to Goa holiday.');
  });

  it('calls someone who has left "Someone" and survives an unknown currency', () => {
    expect(composePush([{ ...full, actor: undefined, currency: 'not a code', amount: '3.00' }], true).body)
      .toBe('Someone added not a code 3.00.');
  });

  it('folds several into one, and opens the list when they span groups', () => {
    expect(composePush([full, settle], true).body).toBe('2 new updates. Latest: Bala paid Asha ₹45.');
    const spread = composePush([full, { ...settle, group_id: G2 }], true);
    expect(spread).toEqual({ title: 'FinatriX', body: '2 new updates in your groups.', href: '/tools/groups', groupId: null });
  });
});

const env = (values: Record<string, string>) => (name: string) => values[name];

describe('configuration fails closed', () => {
  it('has no sender without keys, or with half of them', () => {
    expect(configuredSenders(env({}))).toEqual({ android: null, ios: null });
    expect(fcmConfig(env({ FCM_SERVICE_ACCOUNT: 'not json' }))).toBeNull();
    expect(fcmConfig(env({ FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'p', client_email: 'a@b' }) }))).toBeNull();
    expect(fcmConfig(env({
      FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: '../other', client_email: 'a@b', private_key: 'PRIVATE KEY' }),
    }))).toBeNull();
    expect(apnsConfig(env({ APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T' }))).toBeNull();
    expect(apnsConfig(env({ APNS_KEY_ID: 'K', APNS_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----' }))).toBeNull();
  });
});

async function pem(algorithm: RsaHashedKeyGenParams | EcKeyGenParams): Promise<string> {
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
}

const text = composePush([full], false);

/** A fetch that answers each URL from a list, in order. */
function answers(...list: Array<[number, unknown]>) {
  const urls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const [status, body] = list.shift()!;
    return new Response(body === null ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { impl, urls };
}

describe('what a failed send means', () => {
  it('Google: only an unregistered or foreign token is forgotten', async () => {
    const cfg = {
      projectId: 'p', clientEmail: 'a@b',
      privateKeyPem: await pem({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }),
    };
    const fail = (errorCode: string) => ({ error: { details: [{ errorCode }] } });
    const net = answers(
      [200, { access_token: 't', expires_in: 3600 }],
      [200, {}], [404, fail('UNREGISTERED')], [403, fail('SENDER_ID_MISMATCH')],
      [400, fail('INVALID_ARGUMENT')], [401, {}], [429, fail('QUOTA_EXCEEDED')],
    );
    const send = fcmSender(cfg, net.impl);
    const results = [];
    for (let i = 0; i < 6; i += 1) results.push(await send('token', text));
    expect(results).toEqual(['sent', 'gone', 'gone', 'failed', 'failed', 'failed']);
    expect(net.urls.filter((u) => u.includes('oauth2'))).toHaveLength(1);
  });

  it('Google: a refused service account throws rather than forgetting phones', async () => {
    const cfg = {
      projectId: 'p', clientEmail: 'a@b',
      privateKeyPem: await pem({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }),
    };
    await expect(fcmSender(cfg, answers([400, { error: 'invalid_grant' }]).impl)('token', text)).rejects.toThrow('google token 400');
  });

  it('Apple: tries the sandbox for an unknown token, and forgets only dead ones', async () => {
    const cfg = { keyId: 'K', teamId: 'T', privateKeyPem: await pem({ name: 'ECDSA', namedCurve: 'P-256' }) };
    const token = 'ab'.repeat(32);
    const bad: [number, unknown] = [400, { reason: 'BadDeviceToken' }];
    const net = answers(
      [200, null],
      bad, [200, null],
      bad, bad,
      [410, { reason: 'Unregistered' }],
      [400, { reason: 'DeviceTokenNotForTopic' }],
      [403, { reason: 'InvalidProviderToken' }],
      bad, [403, { reason: 'BadEnvironmentKeyInToken' }],
    );
    const send = apnsSender(cfg, net.impl);
    const results = [];
    for (let i = 0; i < 7; i += 1) results.push(await send(token, text));
    expect(results).toEqual(['sent', 'sent', 'gone', 'gone', 'gone', 'failed', 'failed']);
    expect(net.urls[2]).toBe(`https://api.sandbox.push.apple.com/3/device/${token}`);
  });

  it('Apple: never puts anything but a hex token into the address', async () => {
    const net = answers();
    const send = apnsSender({ keyId: 'K', teamId: 'T', privateKeyPem: 'unused PRIVATE KEY' }, net.impl);
    expect(await send('../../x', text)).toBe('gone');
    expect(net.urls).toEqual([]);
  });
});
