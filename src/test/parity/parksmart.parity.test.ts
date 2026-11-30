import { describe, it, expect, beforeAll } from 'vitest';
import toolsHtml from './__fixtures__/original-tools-app.html?raw';
import { extractFnSource, extractConstSource, evalOriginalConst, compileScope } from './harness';
import {
  PS_OPTS, PS_M, PS_DL, psTax, computeParkSmart, type ParkOption,
} from '../../tools/lib/parksmart';
import { fmt } from '../../tools/lib/format';

beforeAll(() => {
  (window as unknown as { scrollTo: () => void }).scrollTo = () => {};
});

/**
 * Dated India figures re-baselined since the archive was taken (read from SBI and
 * RBI on 29 November 2026; sources are beside `PS_OPTS`). Data only: the archived
 * `psTax` and `psCalc` run unchanged on these inputs, so every ranking assertion
 * below still proves formula parity. Anything not named here must still match
 * the archive exactly. `was` is checked against the archive.
 */
const REBASELINED: Record<string, { was: Partial<ParkOption>; now: Partial<ParkOption> }> = {
  'Savings account': {
    was: { rate: 3.5, d: 'Instant access. First ₹10K interest tax-free under 80TTA (old regime). Small Finance Banks offer 6–7%.' },
    now: { rate: 2.5, d: 'Instant access. First ₹10K interest tax-free under 80TTA (old regime). Jana Small Finance Bank pays 2.5–7%, rising with the balance.' },
  },
  'Liquid mutual fund': {
    was: { rate: 7.0, d: 'Redeems next business day. Category avg 30-day annualised ~7%. Ideal 1 week – 3 months.' },
    now: { rate: 6.35, d: 'Redeems next business day. SBI Liquid Fund returned 6.35% in the year to October 2026. Ideal 1 week – 3 months.' },
  },
  'Overnight fund': {
    was: { rate: 6.2, d: '1-day maturity paper. Safest MF category. Slightly below liquid funds but zero duration risk.' },
    now: { rate: 5.17, d: '1-day maturity paper. Safest MF category. Below liquid funds but zero duration risk. SBI’s fund returned 5.17% in the year to October 2026.' },
  },
  'Bank FD (1 yr)': {
    was: { rate: 7.0, d: 'SBI/HDFC: 6.5–7%. Small Finance Banks: 7.5–8%. DICGC insured to ₹5L. ~1% premature exit penalty.' },
    now: { rate: 6.25, d: 'SBI: 6.25%. Jana Small Finance Bank: 7% for one year. DICGC insured to ₹5L. SBI’s early exit penalty is 0.5–1%.' },
  },
  'Arbitrage fund': {
    was: { rate: 7.1, d: 'Exploits cash-futures spread. Equity tax: 20% STCG, 12.5% LTCG above ₹1.25L. Best for 20–30% slab holders after 3+ months.' },
    now: { rate: 6.09, d: 'Exploits cash-futures spread. Equity tax: 20% STCG, 12.5% LTCG above ₹1.25L. Best for 20–30% slab holders after 3+ months. SBI’s fund returned 6.09% in the year to October 2026.' },
  },
  '91-day T-Bill': {
    was: { rate: 6.5 },
    now: { rate: 5.88 },
  },
  'Money market fund': {
    was: { rate: 6.8, d: 'CDs, CPs, T-bills up to 1-year. Lower volatility than liquid, slightly higher yield.' },
    now: { rate: 5.79, d: 'CDs, CPs, T-bills up to 1-year. Slightly longer paper than a liquid fund. SBI’s fund returned 5.79% in the year to October 2026.' },
  },
  'Ultra short duration': {
    was: { rate: 7.0, d: '3–6 month Macaulay duration. Minor NAV moves. Good for 3–9 month horizon.' },
    now: { rate: 6.06, d: '3–6 month Macaulay duration. Minor NAV moves. Good for 3–9 month horizon. SBI’s fund returned 6.06% in the year to October 2026.' },
  },
  'Short duration fund': {
    was: { rate: 7.4, d: '1–3 year bond portfolio. Higher yield but sensitive to rate changes. Best for 6+ months.' },
    now: { rate: 3.58, d: '1–3 year bond portfolio. Sensitive to rate changes: SBI’s fund returned 3.58% in the year to October 2026. Best for 6+ months.' },
  },
  'Sweep-in FD': {
    was: { rate: 6.6 },
    now: { rate: 6.25 },
  },
};

const ARCHIVED_OPTS = evalOriginalConst(toolsHtml, 'PS_OPTS') as ParkOption[];
const EXPECTED_OPTS = ARCHIVED_OPTS.map((o) => ({ ...o, ...REBASELINED[o.n]?.now }));

describe('parksmart parity — data tables', () => {
  it('re-baselines only rows that exist, from the values the archive holds', () => {
    for (const [name, { was }] of Object.entries(REBASELINED)) {
      expect(ARCHIVED_OPTS.find((o) => o.n === name), name).toMatchObject(was);
    }
  });

  it('PS_OPTS matches the source apart from the dated re-baselines; PS_M / PS_DL exactly', () => {
    expect(PS_OPTS).toEqual(EXPECTED_OPTS);
    expect(PS_M).toEqual(evalOriginalConst(toolsHtml, 'PS_M'));
    expect(PS_DL).toEqual(evalOriginalConst(toolsHtml, 'PS_DL'));
  });
});

describe('parksmart parity — psTax across the grid', () => {
  const original = compileScope<(opt: ParkOption, gross: number, months: number, slab: number, amt: number) => number>(
    [extractFnSource(toolsHtml, 'psTax')],
    'psTax'
  );
  it('matches original psTax for equity/slab80tta/slab', () => {
    const opts = PS_OPTS;
    for (const opt of opts) {
      for (const gross of [0, 1000, 12500, 130000, 260000]) {
        for (const months of [0.5, 2, 4.5, 9, 15]) {
          for (const slab of [0, 0.2, 0.3]) {
            expect(psTax(opt, gross, months, slab, 100000)).toBe(original(opt, gross, months, slab, 100000));
          }
        }
      }
    }
  });
});

const TEMPLATE = `<input id="ps-amount"><input id="ps-duration"><input id="ps-slab"><div id="ps-input"></div><div id="ps-result" class="hidden"></div>`;

const runner = new Function(
  'P',
  `
  ${extractConstSource(toolsHtml, 'PS_OPTS')}
  PS_OPTS.forEach((o) => Object.assign(o, P.overrides[o.n]));
  ${extractConstSource(toolsHtml, 'PS_M')}
  ${extractConstSource(toolsHtml, 'PS_DL')}
  ${extractFnSource(toolsHtml, 'fmt')}
  ${extractFnSource(toolsHtml, 'num')}
  ${extractFnSource(toolsHtml, 'psTax')}
  function fxNotify(){}
  document.getElementById('ps-amount').value = String(P.amt);
  document.getElementById('ps-duration').value = P.dur;
  document.getElementById('ps-slab').value = String(P.slab);
  ${extractFnSource(toolsHtml, 'psCalc')}
  psCalc();
  const res = document.getElementById('ps-result');
  const cards = Array.from(res.querySelectorAll('.result-card-anim'));
  const heroGrid = res.querySelector('.result-hero-anim .grid3');
  return {
    hidden: res.classList.contains('hidden'),
    names: cards.map((c) => c.querySelector('span[style*="flex:1"]').textContent),
    nets: cards.map((c) => c.querySelector('span[style*="var(--green)"]').textContent),
    effRates: cards.map((c) => (c.textContent.match(/Post-tax ([\\d.]+)%/) || [])[1]),
    heroNet: heroGrid ? heroGrid.children[0].firstElementChild.textContent : null,
    heroEff: heroGrid ? heroGrid.children[1].firstElementChild.textContent : null,
    hasSplit: res.textContent.includes('Smart split idea'),
  };
`
) as (p: { amt: number; dur: string; slab: number; overrides: Record<string, Partial<ParkOption>> }) => {
  hidden: boolean; names: string[]; nets: string[]; effRates: (string | undefined)[];
  heroNet: string | null; heroEff: string | null; hasSplit: boolean;
};

function runOriginal(amt: number, dur: string, slab: number) {
  document.body.innerHTML = TEMPLATE;
  document.getElementById('ps-result')!.classList.add('hidden');
  const overrides = Object.fromEntries(Object.entries(REBASELINED).map(([n, r]) => [n, r.now]));
  return runner({ amt, dur, slab, overrides });
}

const AMOUNTS = [5000, 50000, 100000, 500000, 2500000];
const DURS = ['0-1', '1-3', '3-6', '6-12', '12+'];
const SLABS = [0, 20, 30];

describe('parksmart parity — psCalc ranking', () => {
  for (const amt of AMOUNTS) {
    for (const dur of DURS) {
      for (const slabPct of SLABS) {
        it(`amt=${amt} dur=${dur} slab=${slabPct}%`, () => {
          const r = computeParkSmart(amt, dur, slabPct / 100);
          const dom = runOriginal(amt, dur, slabPct);
          expect(dom.hidden).toBe(false);
          expect(dom.names).toEqual(r.ranked.map((o) => o.n));
          expect(dom.nets).toEqual(r.ranked.map((o) => fmt(o.net)));
          expect(dom.effRates).toEqual(r.ranked.map((o) => o.effRate.toFixed(2)));
          expect(dom.heroNet).toBe(fmt(r.best!.net));
          expect(dom.heroEff).toBe(r.best!.effRate.toFixed(2) + '%');
          expect(dom.hasSplit).toBe(r.split !== null);
        });
      }
    }
  }

  it('rejects amounts under ₹1,000', () => {
    const dom = runOriginal(500, '3-6', 20);
    expect(dom.hidden).toBe(true);
    expect(computeParkSmart(500, '3-6', 0.2).valid).toBe(false);
  });
});
