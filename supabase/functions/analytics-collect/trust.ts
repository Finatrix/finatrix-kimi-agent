// What the public analytics endpoint may believe (2.0.1 audit m87).
//
// analytics-collect is unauthenticated: anyone can post a batch. Counts of
// page views can tolerate that; revenue numbers cannot.
//
// Subscription outcomes are facts the server already records itself: the
// Stripe webhook writes `subscription_started` / `subscription_renewed` when it
// applies a payment, and expire_subscriptions() writes `subscription_expired`
// (both with props.src = 'server'). The browser still sends these events, and
// they stay in ALLOWED_EVENTS so the taxonomy tests keep the client and the
// collector in step, but the collector drops them instead of storing them.
export const SERVER_RECORDED_EVENTS: ReadonlySet<string> = new Set([
  'subscription_started', 'subscription_renewed', 'subscription_expired',
]);

// Checkout events describe a payment attempt as the browser saw it. They may
// keep their enum props (plan, period, where) but never a number: no figure
// from the browser can stand for money.
export const REVENUE_ATTEMPT_EVENTS: ReadonlySet<string> = new Set([
  'checkout_started', 'checkout_completed', 'checkout_failed', 'careers_checkout_clicked',
]);

/** Whether a browser-sent event of this name is stored at all. */
export function storedFromBrowser(event: string): boolean {
  return !SERVER_RECORDED_EVENTS.has(event);
}

/** The props kept for this event, given props already sanitised to allowlisted primitives. */
export function trustedProps(event: string, props: Record<string, unknown>): Record<string, unknown> {
  if (!REVENUE_ATTEMPT_EVENTS.has(event)) return props;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) if (typeof v !== 'number') out[k] = v;
  return out;
}
