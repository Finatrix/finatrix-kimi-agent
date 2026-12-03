// FinatriX — privacy-first analytics ingest.
//
// Public, cookieless, anonymous endpoint. It accepts a small batch of allowlisted
// events from the browser and writes them with the service role (so the table can
// deny all direct client writes). It NEVER stores the IP or any device signal —
// the IP is used only, in memory, for abuse rate-limiting and is then discarded.
//
// Deploy:  supabase functions deploy analytics-collect --no-verify-jwt
//   (public on purpose — there is no user to authenticate; abuse is bounded by
//    per-IP rate limiting + strict validation + a table clients cannot read.)
//
// ⚠️ THE `--no-verify-jwt` FLAG IS LOAD-BEARING, NOT A PREFERENCE.
// The client ships batches with `navigator.sendBeacon`, which cannot attach an
// Authorization header. Deployed with the platform default (verify_jwt = true)
// the gateway answers 401 UNAUTHORIZED_NO_AUTH_HEADER *before* this code runs,
// and because beacons are fire-and-forget the browser never notices — so 100%
// of analytics, error reports and web vitals vanish while every dashboard shows
// a plausible, empty zero. That is exactly what happened in production; a
// re-deploy without the flag silently re-breaks it. `npm run verify:deploy`
// probes this endpoint anonymously and fails when the gate is back on.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { rateLimited } from '../_shared/ratelimit.ts';
import { corsHeaders } from '../_shared/origins.ts';
import { clientIp } from '../_shared/clientIp.ts';
import { overSharedQuota } from '../_shared/sharedQuota.ts';
import { storedFromBrowser, trustedProps } from './trust.ts';

const RATE_PER_MINUTE = Number(Deno.env.get('ANALYTICS_RATE_PER_MINUTE') ?? '120');
// A ceiling every isolate shares. The per-IP key is caller-settable and CORS only
// binds browsers, so this is what actually bounds a flood of forged batches.
const GLOBAL_RATE_PER_MINUTE = Number(Deno.env.get('ANALYTICS_GLOBAL_RATE_PER_MINUTE') ?? '3000');
const MAX_BODY_BYTES = 16_384;
const MAX_EVENTS = 50;

// CORS: see ../_shared/origins.ts. This endpoint is UNAUTHENTICATED, so the
// allowlist stays strict — `reflectAnyWebOrigin: false` — or any site on the
// internet could post events into FinatriX's analytics table.

// Must mirror the client taxonomy in src/lib/analytics.ts. `analytics.test.ts`
// parses this file and fails if the two lists disagree — necessary because this
// function is deployed by hand and therefore drifts, and the failure is silent
// in the worst direction: a client sends a new event, this set does not contain
// it, and the event is dropped here with a 204. The dashboard shows zero and
// nothing anywhere reports an error.
const ALLOWED_EVENTS = new Set([
  'page_view', 'tool_view', 'tool_completed', 'signup_prompt_shown',
  'signup_prompt_action', 'web_vital', 'app_error', 'route_not_found',
  'careers_paywall_view', 'careers_checkout_clicked', 'careers_paywall_closed',
  'signup_started', 'signup_completed',
  'checkout_started', 'checkout_completed', 'checkout_failed',
  'subscription_started', 'subscription_renewed', 'subscription_expired',
  'ai_message_sent', 'ai_answer_reported', 'report_exported', 'resume_uploaded', 'job_search_completed',
  'match_queue_decided', 'command_run',
  'methodology_opened', 'next_step_clicked', 'market_changed', 'guide_tool_opened',
]);
// `plan` and `period` are plan identifiers ('professional') and billing periods
// ('yearly') — low-cardinality enums chosen by us, never anything the user
// typed. No key here may ever carry free text or a monetary amount.
const ALLOWED_PROP_KEYS = new Set([
  'tool', 'route', 'action', 'metric', 'rating', 'value', 'bucket',
  'kind', 'where', 'count', 'ok', 'step', 'plan', 'period',
]);
const MAX_STRING = 64;

function corsFor(req: Request): Record<string, string> {
  return corsHeaders(req, {
    headers: 'content-type',
    methods: 'POST, OPTIONS',
    reflectAnyWebOrigin: false,
    // navigator.sendBeacon always sends credentials mode "include"; without
    // this the browser drops every beacon before it is sent. Safe only because
    // the allowlist above is strict — see CorsOptions in ../_shared/origins.ts.
    allowCredentials: true,
  });
}

function sanitizeProps(input: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!ALLOWED_PROP_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, MAX_STRING);
  }
  return out;
}

Deno.serve(async (req) => {
  const CORS = corsFor(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS });

  // Per-IP burst limiting. The IP is read for this check only and never stored.
  const ip = clientIp(req.headers);
  if (ip && rateLimited(`analytics:${ip}`, RATE_PER_MINUTE)) {
    return new Response(null, { status: 429, headers: CORS });
  }

  // Refuse an oversized body BEFORE reading it. `await req.text()` pulls the
  // whole stream into this isolate's memory, so checking the length afterwards
  // means the cost has already been paid — the check only stopped the parse.
  // A missing or lying Content-Length is still bounded by the length check
  // below, which is why both exist.
  const declared = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return new Response(null, { status: 413, headers: CORS });
  }

  const raw = await req.text();
  // Bytes, not UTF-16 code units: `raw.length` counts the latter, so a body of
  // multi-byte characters passed a check it was up to three times over.
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return new Response(null, { status: 413, headers: CORS });
  }

  let body: { sid?: unknown; events?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400, headers: CORS });
  }

  const sid = typeof body.sid === 'string' ? body.sid.slice(0, 64) : '';
  const events = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS) : [];
  if (!sid || events.length === 0) return new Response(null, { status: 204, headers: CORS });

  const rows: { session_id: string; event: string; props: Record<string, unknown>; client_t: number | null }[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const e = (ev as { e?: unknown }).e;
    if (typeof e !== 'string' || !ALLOWED_EVENTS.has(e)) continue;
    // Subscription outcomes are recorded by the server; never trust a browser's.
    if (!storedFromBrowser(e)) continue;
    const t = (ev as { t?: unknown }).t;
    rows.push({
      session_id: sid,
      event: e,
      props: trustedProps(e, sanitizeProps((ev as { p?: unknown }).p)),
      client_t: typeof t === 'number' && Number.isFinite(t) ? Math.round(t) : null,
    });
  }
  if (rows.length === 0) return new Response(null, { status: 204, headers: CORS });

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  if (await overSharedQuota(admin, 'analytics:global:min', 'all', GLOBAL_RATE_PER_MINUTE, 60)) {
    return new Response(null, { status: 429, headers: CORS });
  }

  const { error } = await admin.from('analytics_events').insert(rows);
  if (error) {
    console.error('analytics-collect insert failed', error.message);
    return new Response(null, { status: 502, headers: CORS });
  }
  return new Response(null, { status: 204, headers: CORS });
});
