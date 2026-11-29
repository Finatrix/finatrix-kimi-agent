// FinatriX — push notifications for group activity.
//
// Two callers, told apart by how they prove who they are:
//
//  1. The app, with the person's session: POST { action: 'status' }.
//     Answers { android, ios }: whether this deployment can really deliver to
//     that platform. The app shows nothing about notifications otherwise.
//     (A phone registers itself straight with the database, through
//     register_push_device.)
//
//  2. The database's minute schedule (supabase/push_schedule.sql), with the
//     GROUP_PUSH_SECRET shared secret in `x-push-secret`: takes the waiting
//     activity (claim_group_push), sends one notification to each phone, and
//     forgets the tokens Apple or Google say are gone.
//
// It fails closed: without the secret, a platform's keys, the migration
// (20261129000100_group_push.sql) or the schedule, status says false and
// nothing is sent. Logs carry counts only: never a token, name or amount.
//
// Deploy:  supabase functions deploy group-push --no-verify-jwt
//          (the schedule has no session; both callers are checked here)
// Needs:   SUPABASE_SERVICE_ROLE_KEY (set automatically for deployed functions)
//          and the secrets listed in send.ts. Guide: docs/PUSH.md.

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { rateLimited } from '../_shared/ratelimit.ts';
import { corsHeaders } from '../_shared/origins.ts';
import { clientIp } from '../_shared/clientIp.ts';
import { isAuthorized } from '../_shared/secret.ts';
import { composePush, type PushEvent } from './message.ts';
import { configuredSenders, type Senders } from './send.ts';

const PER_IP_PER_MINUTE = 30;
/** Queued activity taken per run; anything beyond it goes a minute later. */
const BATCH = 500;
/** Notifications in flight at once. */
const PARALLEL = 20;

interface Delivery { token: string; platform: 'android' | 'ios'; show_details: boolean; events: PushEvent[] }

function corsFor(req: Request): Record<string, string> {
  return corsHeaders(req, {
    headers: 'authorization, x-client-info, apikey, content-type',
    methods: 'POST, OPTIONS',
    // Bearer-token endpoint with no cookie auth: any origin is harmless, and
    // the apps (https://localhost, capacitor://localhost) must be able to call it.
    reflectAnyWebOrigin: true,
  });
}

// Kept between calls in a warm isolate, so Google and Apple sign-in tokens are
// reused rather than made again every minute.
let senderCache: Senders | null = null;
function senders(): Senders {
  senderCache ??= configuredSenders((name) => Deno.env.get(name));
  return senderCache;
}

async function dispatch(admin: SupabaseClient) {
  const { android, ios } = senders();
  // Nothing configured: leave the queue alone; it empties itself within an hour.
  if (!android && !ios) return { status: 200, body: { disabled: true, sent: 0 } };

  const { data, error } = await admin.rpc('claim_group_push', { p_limit: BATCH });
  if (error || !Array.isArray(data)) {
    console.error('group-push claim failed', String(error?.message ?? 'no data').slice(0, 300));
    return { status: 500, body: { error: 'Could not read the queue.' } };
  }

  const tally = { sent: 0, failed: 0, skipped: 0 };
  const gone: string[] = [];
  const queue = [...(data as Delivery[])];
  const phones = queue.length;
  const worker = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      const send = d.platform === 'ios' ? ios : android;
      if (!send || !d.events?.length) {
        tally.skipped += 1;
        continue;
      }
      try {
        const result = await send(d.token, composePush(d.events, d.show_details === true));
        if (result === 'gone') gone.push(d.token);
        else tally[result] += 1;
      } catch (e) {
        tally.failed += 1;
        console.error('group-push send failed', d.platform, String((e as Error)?.message ?? e).slice(0, 120));
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  if (gone.length) {
    const dropped = await admin.rpc('drop_push_tokens', { p_tokens: gone });
    if (dropped.error) console.error('group-push could not drop dead tokens', gone.length);
  }
  const body = { phones, ...tally, removed: gone.length };
  console.log(JSON.stringify({ fn: 'group-push', ...body }));
  return { status: 200, body };
}

/** Which platforms a notification would really reach. Any doubt is "no". */
async function status(admin: SupabaseClient) {
  const off = { android: false, ios: false };
  const { android, ios } = senders();
  if ((!android && !ios) || (Deno.env.get('GROUP_PUSH_SECRET') ?? '').length < 32) return off;
  const { data, error } = await admin.rpc('group_push_ready');
  if (error || data !== true) return off;
  return { android: !!android, ios: !!ios };
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = (code: number, body: unknown) =>
    new Response(JSON.stringify(body), { status: code, headers: { ...cors, 'Content-Type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceKey) return json(503, { error: 'Notifications are not available.' });
  const admin = () => createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const secret = req.headers.get('x-push-secret');
  if (secret !== null) {
    if (!isAuthorized(secret, Deno.env.get('GROUP_PUSH_SECRET'))) return json(401, { error: 'unauthorized' });
    const result = await dispatch(admin());
    return json(result.status, result.body);
  }

  const ip = clientIp(req.headers);
  if (ip && rateLimited(`group-push:ip:${ip}`, PER_IP_PER_MINUTE)) {
    return json(429, { error: 'Too many tries. Wait a minute and try again.' });
  }

  // Identify the caller from their own token — never from the body.
  const asUser = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
  const { data: userData, error: userErr } = await asUser.auth.getUser();
  if (userErr || !userData?.user) return json(401, { error: 'Sign in to use notifications.' });

  let body: { action?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'Invalid request.' });
  }
  if (body.action !== 'status') return json(400, { error: 'Invalid request.' });
  return json(200, await status(admin()));
});
