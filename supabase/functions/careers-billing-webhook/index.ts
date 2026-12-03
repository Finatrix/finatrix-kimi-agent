// FinatriX Careers — Stripe webhook (Phase 4, Module 2).
//
// Stripe calls this directly — no user session, no browser Origin, no CORS.
// Trust comes entirely from verifying the `Stripe-Signature` header against
// STRIPE_WEBHOOK_SECRET (Stripe's documented v1 HMAC-SHA256 scheme), computed
// with Web Crypto rather than pulling in the Stripe SDK for one check. That
// verification — the whole trust boundary — lives in `./signature.ts` so it can
// be tested without standing up the function; see `signature.test.ts`.
//
// Deploy:  supabase functions deploy careers-billing-webhook --no-verify-jwt
// Secret:  supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_...
// Then in the Stripe Dashboard: add an endpoint pointing at this function's
// URL, listening for checkout.session.completed / async_payment_succeeded /
// async_payment_failed / charge.refunded / charge.dispute.created, and copy the
// signing secret it gives you back here.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { verifyStripeSignature } from './signature.ts';
import { fulfilPayment, recordFailedPayment, recordSubscriptionEvent, revokePayment, type WebhookDb } from './fulfil.ts';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function fetchHostedInvoiceUrl(invoiceId: string | null, stripeKey: string): Promise<string> {
  if (!invoiceId) return '';
  try {
    const res = await fetch(`https://api.stripe.com/v1/invoices/${invoiceId}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
    });
    if (!res.ok) return '';
    const invoice = await res.json();
    return String(invoice.hosted_invoice_url ?? '');
  } catch {
    return '';
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
  if (!webhookSecret || !stripeKey) return json(503, { error: 'Payments are not configured yet.' });

  const rawBody = await req.text();
  const signed = await verifyStripeSignature(rawBody, req.headers.get('Stripe-Signature'), webhookSecret);
  if (!signed) return json(400, { error: 'Invalid signature.' });

  let event: { type: string; data: { object: Record<string, unknown> } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json(400, { error: 'Invalid JSON.' });
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const db = admin as unknown as WebhookDb;

  if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
    const object = event.data.object as { payment_intent?: string | null; refunded?: boolean };
    // A partial refund leaves `refunded` false, and the customer keeps their access.
    if (!object.payment_intent || (event.type === 'charge.refunded' && !object.refunded)) {
      return json(200, { ok: true, skipped: true });
    }
    const status = event.type === 'charge.refunded' ? 'refunded' : 'disputed';
    // Non-2xx on failure: Stripe retries, and the payment is still 'paid' for it.
    const done = await revokePayment(db, object.payment_intent, status);
    return done ? json(200, { ok: true }) : json(500, { error: 'Could not revoke access.' });
  }

  const session = event.data.object as {
    id: string; payment_intent: string | null; invoice: string | null;
    payment_status: string; amount_total: number | null; currency: string | null;
    customer: string | null; metadata: Record<string, string> | null;
  };

  if (event.type === 'checkout.session.async_payment_failed') {
    const meta = session.metadata ?? {};
    if (meta.user_id) {
      const saved = await recordFailedPayment(db, {
        user_id: meta.user_id,
        amount: (session.amount_total ?? 0) / 100,
        currency: (session.currency ?? 'inr').toUpperCase(),
        provider_ref: session.payment_intent ?? session.id,
      });
      if (!saved) return json(500, { error: 'Could not record the failed payment.' });
    }
    return json(200, { ok: true });
  }

  const isFulfillable = event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded';
  if (!isFulfillable || session.payment_status !== 'paid') return json(200, { ok: true, skipped: true });

  const meta = session.metadata ?? {};
  const userId = meta.user_id;
  const planId = meta.plan_id;
  const period = meta.period === 'yearly' ? 'yearly' : 'monthly';
  if (!userId || !planId) {
    console.error('checkout.session missing metadata', session.id);
    return json(200, { ok: true, skipped: true }); // ack so Stripe stops retrying an unfulfillable event
  }

  // Stripe redelivers events, and `completed` can race `async_payment_succeeded`.
  // The claim and the extension are one database transaction keyed on the
  // payment, so a payment extends the period exactly once (see fulfil.ts).
  const outcome = await fulfilPayment(db, {
    userId,
    planId,
    period,
    providerRef: session.payment_intent ?? session.id,
    amount: (session.amount_total ?? 0) / 100,
    currency: (session.currency ?? 'inr').toUpperCase(),
    invoiceUrl: await fetchHostedInvoiceUrl(session.invoice, stripeKey),
    customerId: session.customer ?? '',
    sessionId: session.id,
  });
  if (!outcome.ok) return json(500, { error: 'Could not apply the payment.' });
  if (outcome.result === 'duplicate') return json(200, { ok: true, duplicate: true });

  await recordSubscriptionEvent(db, outcome.priorPaid, planId, period);
  return json(200, { ok: true });
});
