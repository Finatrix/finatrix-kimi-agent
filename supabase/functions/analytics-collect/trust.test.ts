import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { storedFromBrowser, trustedProps, SERVER_RECORDED_EVENTS } from './trust.ts';

// 2.0.1 audit m87: anyone could post fake subscription events to the public
// collector and inflate the revenue counts.
describe('analytics-collect trust rules', () => {
  it('drops subscription outcomes sent by a browser', () => {
    for (const e of ['subscription_started', 'subscription_renewed', 'subscription_expired']) {
      expect(storedFromBrowser(e)).toBe(false);
    }
  });

  it('still stores ordinary events', () => {
    for (const e of ['page_view', 'tool_completed', 'checkout_completed', 'web_vital']) expect(storedFromBrowser(e)).toBe(true);
  });

  it('strips every number from checkout events but keeps their labels', () => {
    expect(trustedProps('checkout_completed', { plan: 'professional', period: 'yearly', value: 999999, count: 50 }))
      .toEqual({ plan: 'professional', period: 'yearly' });
    expect(trustedProps('checkout_failed', { where: 'abandoned', ok: false })).toEqual({ where: 'abandoned', ok: false });
  });

  it('leaves numbers alone where they are not money', () => {
    expect(trustedProps('web_vital', { metric: 'LCP', value: 2100 })).toEqual({ metric: 'LCP', value: 2100 });
  });

  it('only drops events the server really records', () => {
    // Each of these must have a server writer, or dropping it loses the metric.
    const webhook = readFileSync(join(__dirname, '..', 'careers-billing-webhook', 'fulfil.ts'), 'utf8');
    const expiry = readFileSync(join(__dirname, '..', '..', 'migrations', '20261203100400_server_subscription_events.sql'), 'utf8');
    expect(webhook).toContain("'subscription_renewed' : 'subscription_started'");
    expect(expiry).toContain("'subscription_expired'");
    expect([...SERVER_RECORDED_EVENTS].sort()).toEqual(['subscription_expired', 'subscription_renewed', 'subscription_started']);
  });

  it('is applied by the collector before rows are stored', () => {
    const src = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    expect(src).toMatch(/if \(!storedFromBrowser\(e\)\) continue;/);
    expect(src).toMatch(/props: trustedProps\(e, sanitizeProps\(/);
  });
});
