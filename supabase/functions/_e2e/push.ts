// End-to-end check of group push with no Docker, no Firebase or Apple account
// and nothing installed in the repo. Real Postgres (PGlite) is set up the way
// Supabase sets up a project, the real migrations run on it, and then:
//   1. the groups probes and supabase/probes/group_push_probe.sql prove the
//      policies, the queue and who hears what (each rolls itself back);
//   2. supabase/push_schedule.sql runs against stand-ins for pg_cron, pg_net
//      and Vault, to show when it would and wouldn't call the function;
//   3. the real `group-push` function runs, its database calls answered by the
//      same Postgres and its calls to Google and Apple answered by mocks that
//      check the signatures it sends.
//
//   deno run --node-modules-dir=none --no-lock -A supabase/functions/_e2e/push.ts
//
// Not a deployed function (the leading underscore keeps it out of the deploy
// and drift lists). The keys below are made fresh on every run.
import { PGlite } from 'npm:@electric-sql/pglite@0.3';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, ROOT));
const checks: Array<[string, boolean, unknown]> = [];
const check = (name: string, ok: boolean, detail?: unknown) => checks.push([name, ok, detail]);

const db = new PGlite();

await db.exec(`
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create table auth.sessions (
    id uuid primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    not_after timestamptz
  );
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $$;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                           auth.jwt() ->> 'sub'), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create publication supabase_realtime;
`);

const infra = await read('supabase/careers_provider_infrastructure.sql');
const pick = (re: RegExp) => {
  const m = infra.match(re);
  if (!m) throw new Error(`careers_provider_infrastructure.sql no longer has ${re}`);
  return m[0];
};
await db.exec(pick(/create table if not exists public\.provider_quota[\s\S]*?\n\);/));
await db.exec(pick(/create or replace function public\.increment_provider_quota[\s\S]*?end \$\$;/));

for (const file of ['20261124000100_groups.sql', '20261125000200_group_goals_children.sql', '20261129000100_group_push.sql']) {
  const migration = await read(`supabase/migrations/${file}`);
  await db.exec(migration);
  try {
    await db.exec(migration);
    check(`${file} can run twice`, true);
  } catch (e) {
    check(`${file} can run twice`, false, (e as Error).message);
  }
}

// ── 1. The policy probes, with the push triggers in place ─────────────────
for (const probe of ['groups_rls_probe.sql', 'group_goals_children_probe.sql', 'group_push_probe.sql']) {
  try {
    await db.exec(await read(`supabase/probes/${probe}`));
    check(`${probe} rolls itself back`, false, 'it finished without raising RESULT');
  } catch (e) {
    const message = String((e as Error).message);
    const m = message.match(/RESULT (\[[\s\S]*\])/);
    if (!m) check(`${probe} ran to the end`, false, message);
    else for (const r of JSON.parse(m[1]) as Array<{ check: string; ok: boolean }>) check(`probe: ${r.check}`, r.ok);
  }
}
const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select (${sql})::int as n`, params)).rows[0].n;
check('the probes left nothing behind', (await count(
  '(select count(*) from auth.users) + (select count(*) from public.groups) + (select count(*) from public.push_devices) + (select count(*) from public.push_outbox)')) === 0);

// ── People ────────────────────────────────────────────────────────────────
type Person = { id: string; session: string; token: string };
const people: Person[] = [];
async function person(): Promise<Person> {
  const p = { id: crypto.randomUUID(), session: crypto.randomUUID(), token: `user-${crypto.randomUUID()}` };
  await db.query('insert into auth.users (id, email) values ($1, $2)', [p.id, `e2e-${p.id}@push.invalid`]);
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [p.session, p.id]);
  people.push(p);
  return p;
}
async function as<T>(who: Person | null, sql: string, params: unknown[] = []) {
  const role = who ? 'authenticated' : 'service_role';
  return await db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify(who ? { sub: who.id, session_id: who.session, role } : { role })]);
    await tx.exec(`set local role ${role}`);
    return (await tx.query<{ r: T }>(sql, params)).rows[0]?.r as T;
  });
}

const asha = await person();
const bala = await person();
const chitra = await person();
const made = await as<{ group_id: string; code: string }>(asha,
  "select public.create_group('Rao family', '🏡', 'family', 'Asha', 'INR', true) as r");
for (const [p, name] of [[bala, 'Bala'], [chitra, 'Chitra']] as const) {
  await as(null, 'select public.group_join_by_code($1, $2, $3, true) as r', [p.id, made.code, name]);
}
const memberOf = async (p: Person) =>
  (await db.query<{ id: string }>('select id from public.group_members where group_id = $1 and user_id = $2', [made.group_id, p.id])).rows[0].id;
const ashaMember = await memberOf(asha);

const fcmToken = (tag: string) => `${tag}:APA91b${'x'.repeat(120)}`;
const iosToken = 'A1B2C3D4'.repeat(8);
const register = (p: Person, token: string, platform: 'android' | 'ios', details: boolean) =>
  as(p, 'select public.register_push_device($1, $2, $3) as r', [token, platform, details]);
const addExpense = (amount: number) => as(asha,
  `insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
   values ($1, $2, 'groceries', '2026-11-29', $3) returning id as r`, [made.group_id, amount, ashaMember]);

await register(bala, fcmToken('bala'), 'android', false);
await register(chitra, iosToken, 'ios', true);

// ── 2. The schedule ───────────────────────────────────────────────────────
await db.exec(`
  create schema cron;
  create table cron.job (jobname text primary key, schedule text, command text, active boolean not null default true);
  create function cron.schedule(name text, at text, cmd text) returns bigint language sql as $$
    insert into cron.job (jobname, schedule, command) values (name, at, cmd)
    on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command;
    select 1::bigint;
  $$;
  create schema net;
  create table net.calls (url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$
    insert into net.calls values (url, headers, body); select 1::bigint;
  $$;
  create schema vault;
  create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
`);
check('not ready before the schedule is installed', (await as<boolean>(null, 'select public.group_push_ready() as r')) === false);
const schedule = (await read('supabase/push_schedule.sql')).replace(/^create extension if not exists pg_net;$/m, '');
await db.exec(schedule);
await db.exec(schedule);
const job = await db.query<{ command: string; schedule: string }>("select command, schedule from cron.job where jobname = 'group-push'");
check('the schedule installs one job, every minute, and can be run again', job.rows.length === 1 && job.rows[0].schedule === '* * * * *', job.rows);
check('ready once the schedule is on', (await as<boolean>(null, 'select public.group_push_ready() as r')) === true);
await db.exec("update cron.job set active = false");
check('and not ready when it is switched off', (await as<boolean>(null, 'select public.group_push_ready() as r')) === false);
await db.exec("update cron.job set active = true");

const tick = () => db.exec(job.rows[0].command);
const calls = () => count('select count(*) from net.calls');
const SECRET = 'e2e-push-secret-'.padEnd(48, 'z');
await addExpense(100);
await tick();
check('without the Vault secrets the schedule calls nothing', (await calls()) === 0);
await db.query("insert into vault.decrypted_secrets values ('group_push_url', 'http://fn/'), ('group_push_secret', $1)", [SECRET]);
await db.exec('delete from public.push_outbox');
await tick();
check('with nothing waiting it calls nothing', (await calls()) === 0);
await addExpense(101);
await tick();
const sentCall = await db.query<{ url: string; headers: Record<string, string> }>('select url, headers from net.calls');
check('with activity waiting it calls the function once, with the secret',
  sentCall.rows.length === 1 && sentCall.rows[0].headers['x-push-secret'] === SECRET, sentCall.rows);
await db.exec('delete from public.push_outbox');

// A broken queue must never stop an expense from saving.
await db.exec('alter table public.push_outbox add constraint e2e_broken check (false) not valid');
const saved = await addExpense(102);
check('if queueing fails, the expense still saves', typeof saved === 'string'
  && (await count('select count(*) from public.group_expenses where id = $1', [saved])) === 1);
await db.exec('alter table public.push_outbox drop constraint e2e_broken');

// ── 3. The function ───────────────────────────────────────────────────────
function pem(der: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
}
const rsa = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const claimsOf = (jwt: string) => JSON.parse(new TextDecoder().decode(unb64(jwt.split('.')[1])));
async function verifies(jwt: string, key: CryptoKey, alg: AlgorithmIdentifier | EcdsaParams) {
  const [h, p, s] = jwt.split('.');
  return await crypto.subtle.verify(alg, key, unb64(s), new TextEncoder().encode(`${h}.${p}`));
}

type Sent = { to: 'fcm' | 'apns'; token: string; payload: Record<string, any>; headers: Headers; host: string };
const outbound: Sent[] = [];
/** token → what the mock service answers, e.g. an unregistered phone. */
const answers = new Map<string, { status: number; body: unknown }>();
let signatureOk = true;
let googleTokens = 0;
let rpcDown = false;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const headers = new Headers(req ? req.headers : init.headers);
  const text = async () => (req ? await req.text() : String(init.body ?? ''));
  const auth = (headers.get('Authorization') ?? '').replace(/^bearer /i, '');

  if (url.host === 'oauth2.googleapis.com') {
    googleTokens++;
    const assertion = new URLSearchParams(await text()).get('assertion') ?? '';
    signatureOk &&= await verifies(assertion, rsa.publicKey, { name: 'RSASSA-PKCS1-v1_5' })
      && claimsOf(assertion).scope === 'https://www.googleapis.com/auth/firebase.messaging';
    return Response.json({ access_token: 'google-access', expires_in: 3600 });
  }
  if (url.host === 'fcm.googleapis.com') {
    const payload = JSON.parse(await text());
    signatureOk &&= url.pathname === '/v1/projects/e2e-project/messages:send' && auth === 'google-access';
    const token = payload.message.token as string;
    outbound.push({ to: 'fcm', token, payload: payload.message, headers, host: url.host });
    const a = answers.get(token);
    return a ? Response.json(a.body, { status: a.status }) : Response.json({ name: 'projects/e2e-project/messages/1' });
  }
  if (url.host.endsWith('push.apple.com')) {
    const token = url.pathname.split('/').pop()!;
    signatureOk &&= await verifies(auth, ec.publicKey, { name: 'ECDSA', hash: 'SHA-256' }) && claimsOf(auth).iss === 'TEAM123456';
    outbound.push({ to: 'apns', token, payload: JSON.parse(await text()), headers, host: url.host });
    const a = answers.get(`${url.host}:${token}`);
    return a ? Response.json(a.body, { status: a.status }) : new Response(null, { status: 200 });
  }
  if (url.origin !== 'http://supabase.mock') return realFetch(input, init);
  if (url.pathname === '/auth/v1/user') {
    const who = people.find((p) => p.token === auth);
    return who
      ? Response.json({ id: who.id, aud: 'authenticated', app_metadata: {}, user_metadata: {} })
      : Response.json({ code: 401, msg: 'invalid JWT' }, { status: 401 });
  }
  const fn = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/)?.[1];
  if (fn) {
    if (auth !== 'service') return Response.json({ message: 'service role only' }, { status: 401 });
    if (rpcDown) return Response.json({ code: 'PGRST202', message: 'not found' }, { status: 404 });
    const args = JSON.parse((await text()) || '{}') as Record<string, unknown>;
    const names = Object.keys(args);
    try {
      const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
      return Response.json(await as(null, sql, names.map((n) => args[n])) ?? null);
    } catch (e) {
      return Response.json({ message: String((e as Error).message) }, { status: 400 });
    }
  }
  return Response.json({ message: `unexpected ${url.pathname}` }, { status: 404 });
}) as typeof fetch;

Deno.env.set('SUPABASE_URL', 'http://supabase.mock');
Deno.env.set('SUPABASE_ANON_KEY', 'anon');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service');
for (const name of ['GROUP_PUSH_SECRET', 'FCM_SERVICE_ACCOUNT', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_PRIVATE_KEY']) Deno.env.delete(name);

/** A fresh copy of the function, as a new deploy with the current secrets would be. */
let load = 0;
async function deploy() {
  let handler!: (r: Request) => Promise<Response>;
  (Deno as unknown as { serve: unknown }).serve = (h: (r: Request) => Promise<Response>) => {
    handler = h;
    return { finished: Promise.resolve(), shutdown() {} };
  };
  await import(`${new URL('supabase/functions/group-push/index.ts', ROOT).href}?load=${++load}`);
  let ip = 0;
  return async (opts: { who?: Person | null; secret?: string; body?: unknown; method?: string }) => {
    const res = await handler(new Request('http://fn/', {
      method: opts.method ?? 'POST',
      headers: {
        ...(opts.who ? { Authorization: `Bearer ${opts.who.token}` } : {}),
        ...(opts.secret !== undefined ? { 'x-push-secret': opts.secret } : {}),
        'Content-Type': 'application/json',
        Origin: 'capacitor://localhost',
        'X-Forwarded-For': `198.51.100.${++ip}`,
      },
      body: opts.method === 'GET' || opts.method === 'OPTIONS' ? undefined : JSON.stringify(opts.body ?? {}),
    }));
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
}

// No keys at all: the state production is in after the merge.
let fn = await deploy();
let r = await fn({ method: 'OPTIONS' });
check('answers the app’s CORS preflight', r.status === 200 && r.headers.get('Access-Control-Allow-Origin') === 'capacitor://localhost', r.status);
r = await fn({ method: 'GET' });
check('refuses anything but POST (405)', r.status === 405, r.status);
r = await fn({ who: null, body: { action: 'status' } });
check('status needs a session (401)', r.status === 401, r);
r = await fn({ who: asha, body: { action: 'status' } });
check('with no keys, status says no to both platforms', r.status === 200 && r.body?.android === false && r.body?.ios === false, r);
r = await fn({ secret: SECRET });
check('with no secret configured, nobody can start a send (401)', r.status === 401, r);

Deno.env.set('GROUP_PUSH_SECRET', SECRET);
fn = await deploy();
await addExpense(200);
r = await fn({ secret: SECRET });
check('with the secret but no keys, nothing is sent and the queue is left alone',
  r.status === 200 && r.body?.disabled === true && outbound.length === 0 && (await count('select count(*) from public.push_outbox')) === 1, r);
r = await fn({ who: asha, body: { action: 'status' } });
check('…and status still says no', r.body?.android === false && r.body?.ios === false, r);
await db.exec('delete from public.push_outbox');

Deno.env.set('FCM_SERVICE_ACCOUNT', JSON.stringify({
  project_id: 'e2e-project', client_email: 'push@e2e-project.iam.gserviceaccount.com',
  private_key: pem(await crypto.subtle.exportKey('pkcs8', rsa.privateKey)),
}));
fn = await deploy();
r = await fn({ who: asha, body: { action: 'status' } });
check('with only Firebase keys, status says Android only', r.body?.android === true && r.body?.ios === false, r);
await db.exec('update cron.job set active = false');
r = await fn({ who: asha, body: { action: 'status' } });
check('without the schedule, status says no', r.body?.android === false, r);
await db.exec('update cron.job set active = true');
rpcDown = true;
r = await fn({ who: asha, body: { action: 'status' } });
check('before the migration is applied, status says no rather than failing', r.status === 200 && r.body?.android === false, r);
r = await fn({ secret: SECRET });
check('…and a send reports the problem without sending', r.status === 500 && outbound.length === 0, r);
rpcDown = false;
r = await fn({ who: asha, body: { action: 'send' } });
check('a signed-in person can’t ask for anything but status (400)', r.status === 400, r);

Deno.env.set('APNS_KEY_ID', 'KEY1234567');
Deno.env.set('APNS_TEAM_ID', 'TEAM123456');
Deno.env.set('APNS_PRIVATE_KEY', pem(await crypto.subtle.exportKey('pkcs8', ec.privateKey)).replace(/\n/g, '\\n'));
fn = await deploy();
r = await fn({ who: asha, body: { action: 'status' } });
check('with both, status says both', r.body?.android === true && r.body?.ios === true, r);

for (const wrong of ['', 'short', SECRET.slice(0, -1) + 'y']) {
  r = await fn({ secret: wrong });
  check(`refuses the wrong secret ${JSON.stringify(wrong.slice(0, 8))} (401)`, r.status === 401, r);
}
await db.exec('delete from public.push_outbox');
await addExpense(1200);
r = await fn({ secret: SECRET });
check('sends one notification to each other member’s phone', r.status === 200 && r.body?.sent === 2 && outbound.length === 2, [r.body, outbound.length]);
check('signs Google’s and Apple’s requests correctly', signatureOk);
const toBala = outbound.find((s) => s.to === 'fcm')!;
const toChitra = outbound.find((s) => s.to === 'apns')!;
check('a phone with details hidden gets no name, amount or group name',
  toBala.payload.notification.title === 'FinatriX' && toBala.payload.notification.body === 'New expense in one of your groups.'
    && !/Asha|1,?200|Rao/.test(JSON.stringify(toBala.payload.notification)), toBala.payload);
check('Android: channel, one-hour life, private on a lock screen, and a link to the group',
  toBala.payload.android.notification.channel_id === 'group_activity' && toBala.payload.android.ttl === '3600s'
    && toBala.payload.android.notification.visibility === 'PRIVATE'
    && toBala.payload.data.href === `/tools/groups?g=${made.group_id}`, toBala.payload);
check('a phone that allows details gets them',
  toChitra.payload.aps.alert.title === '🏡 Rao family' && toChitra.payload.aps.alert.body === 'Asha added ₹1,200.', toChitra.payload);
check('Apple: topic, alert push, and the same link',
  toChitra.host === 'api.push.apple.com' && toChitra.headers.get('apns-topic') === 'co.finatrix.app'
    && toChitra.headers.get('apns-push-type') === 'alert' && toChitra.payload.href === `/tools/groups?g=${made.group_id}`, toChitra.headers.get('apns-topic'));
outbound.length = 0;
r = await fn({ secret: SECRET });
check('the same activity is never sent twice', r.body?.sent === 0 && outbound.length === 0, r);

await addExpense(5);
await addExpense(6);
await addExpense(7);
r = await fn({ secret: SECRET });
check('several at once become one notification per phone', outbound.length === 2
  && outbound.find((s) => s.to === 'fcm')!.payload.notification.body === '3 new updates in one of your groups.'
  && outbound.find((s) => s.to === 'apns')!.payload.aps.alert.body === '3 new updates. Latest: Asha added ₹7.', outbound.map((s) => s.payload));
check('and Google’s sign-in token is reused', googleTokens === 1, googleTokens);

// Failures: a passing problem keeps the phone, a dead token removes it.
outbound.length = 0;
answers.set(fcmToken('bala'), { status: 503, body: { error: { status: 'UNAVAILABLE' } } });
answers.set(`api.push.apple.com:${iosToken}`, { status: 400, body: { reason: 'BadDeviceToken' } });
await addExpense(8);
r = await fn({ secret: SECRET });
check('a token production doesn’t know is tried on Apple’s sandbox',
  outbound.some((s) => s.host === 'api.sandbox.push.apple.com') && r.body?.sent === 1 && r.body?.failed === 1 && r.body?.removed === 0, [r.body, outbound.map((s) => s.host)]);
check('a passing failure keeps the phone', (await count('select count(*) from public.push_devices')) === 2);
answers.set(fcmToken('bala'), { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } });
answers.set(`api.push.apple.com:${iosToken}`, { status: 410, body: { reason: 'Unregistered' } });
await addExpense(9);
r = await fn({ secret: SECRET });
check('dead tokens are removed', r.body?.removed === 2 && (await count('select count(*) from public.push_devices')) === 0, r);

// ── Report ────────────────────────────────────────────────────────────────
let failed = 0;
for (const [name, ok, detail] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `\n      ${JSON.stringify(detail)}`}`);
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
await db.close();
Deno.exit(failed ? 1 : 0);
