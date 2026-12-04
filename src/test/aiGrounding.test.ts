import { describe, it, expect } from 'vitest';
import {
  amountsIn, checkAnswer, chartIsGrounded, collectFigures, highlightIsGrounded, percentagesIn,
} from '../tools/ai/grounding';
import { buildSnapshot } from '../tools/ai/context';
import { mergedCats } from '../tools/lib/budget';
import type { ExpenseItem } from '../tools/lib/expense';

/**
 * The grounding check is only worth showing if "traces to your records" means
 * something: it has to pass the amounts a correct answer states, including the
 * ones it works out on the page, and it has to fail amounts that were invented.
 * Both directions are tested here, the second one statistically.
 */

describe('reading amounts out of an answer', () => {
  it.each([
    ['You spent ₹4,237 on groceries.', 4237],
    ['That is Rs. 500 a week.', 500],
    ['Rs 1,200 went on fuel.', 1200],
    ['A $1.2k difference.', 1200],
    ['Roughly ₹1.54 L this year.', 154000],
    ['About ₹2.5 lakh saved.', 250000],
    ['AED 900 on dining.', 900],
    ['1,200 INR on transport.', 1200],
    ['£3.4M is not a budget.', 3.4e6],
    ['₹1,54,000 in Indian grouping.', 154000],
  ])('reads %j as %d', (text, value) => {
    const found = amountsIn(text);
    expect(found).toHaveLength(1);
    expect(found[0].value).toBeCloseTo(value, 5);
  });

  it('does not read a following word as a scale', () => {
    // "m" of "more", "L" of "Lunch": a scale must end the word.
    expect(amountsIn('₹500 more than last month')[0].value).toBe(500);
    expect(amountsIn('₹300 Lunch')[0].value).toBe(300);
  });

  it('ignores numbers that are not money', () => {
    expect(amountsIn('On 12 September, 3 of 5 categories rose 12%.')).toEqual([]);
  });
});

describe('checking amounts against the data', () => {
  const known = collectFigures({
    income: 95000, totalSpent: 45236, spentOnNeedsAndWants: 30236, daysRemaining: 18,
    categories: [
      { name: 'Groceries', budget: 11000, spent: 4237, remaining: 6763, percentOfBudget: 39 },
      { name: 'Eating Out', budget: 6000, spent: 5200, remaining: 800, percentOfBudget: 87 },
    ],
    recurring: [{ estimatedMonthly: 649, monthsSeen: 6 }],
  });

  it('classifies money and counts by field name', () => {
    expect(known.money).toContain(649);       // estimatedMonthly is money…
    expect(known.counts).toContain(6);        // …monthsSeen is not
    expect(known.counts).toContain(18);       // daysRemaining
    expect(known.counts).toContain(39);       // percentOfBudget
  });

  it('passes amounts read straight from the data', () => {
    const r = checkAnswer('Groceries cost ₹4,237 against a ₹11,000 budget.', known);
    expect(r).toEqual({ checked: 2, workedOut: 0, unmatched: [] });
  });

  it('passes a rounded amount at the precision it was written to', () => {
    expect(checkAnswer('Spending is about ₹45,000 so far.', known).unmatched).toEqual([]);
    expect(checkAnswer('Groceries were ₹4.2k.', known).unmatched).toEqual([]);
  });

  it('does not pass a round number that is a different amount', () => {
    // 2,000 is not a rounding of 1,675 — that is 19% out.
    const k = collectFigures({ projectedMonthEnd: 1675 });
    expect(checkAnswer('You will spend ₹2,000.', k).unmatched).toEqual(['₹2,000']);
  });

  it('passes an amount worked out on the same line', () => {
    const lines = [
      'Dining and groceries together: ₹5,200 + ₹4,237 = ₹9,437.',
      'Eating Out is ₹5,200 of ₹6,000, leaving ₹800 — and ₹800 over 18 days is about ₹44 a day.',
    ];
    for (const line of lines) {
      const r = checkAnswer(line, known);
      expect(r.unmatched, line).toEqual([]);
    }
    expect(checkAnswer(lines[0], known).workedOut).toBe(1);
    // A share of an amount at a percentage with evidence of its own — here, one
    // the user asked about.
    const share = 'Setting aside 10% of your ₹95,000 income is ₹9,500 a month.';
    expect(checkAnswer(share, known, 'What if I save 10%?')).toEqual({ checked: 2, workedOut: 1, unmatched: [] });
  });

  it('names a suggested percentage and the amount built on it, not one or the other', () => {
    const r = checkAnswer('Setting aside 10% of your ₹95,000 income is ₹9,500 a month.', known);
    expect(r.unmatched).toEqual(['₹9,500', '10%']);
  });

  it('reports a worked-out amount whose working is not shown', () => {
    const r = checkAnswer('Your two biggest categories came to ₹9,437.', known);
    expect(r.unmatched).toEqual(['₹9,437']);
  });

  it('does not let invented plain numbers ground a total', () => {
    // 3,000 and 4,100 are nowhere in the data, so their sum grounds nothing.
    // (The total is chosen to be near no real figure, so only the arithmetic
    // path could have passed it.)
    const r = checkAnswer('Shopping at 3,000 plus fuel at 4,100 is ₹7,100.', known);
    expect(r.unmatched).toEqual(['₹7,100']);
  });

  it('reports each unmatched amount once, as written', () => {
    const r = checkAnswer('Cap dining at ₹3,500.\nAgain: ₹3,500 is the cap.', known);
    expect(r.unmatched).toEqual(['₹3,500']);
    expect(r.checked).toBe(2);
  });
});

describe('figure tiles', () => {
  const known = collectFigures({ totalSpent: 0, income: 95000, percentOfBudgetUsed: 39, daysRemaining: 18 });

  it('grounds a zero, which is a real figure', () => {
    // A new month genuinely has nothing spent in it. Treating zero as absent
    // withheld the correct tile as if it had been invented — seen on a live
    // account whose September had no transactions.
    expect(highlightIsGrounded({ label: 'Spent', value: 0, unit: 'currency', tone: 'neutral' }, known)).toBe(true);
  });

  it('grounds money, percentages and counts against the right pool', () => {
    expect(highlightIsGrounded({ label: 'Income', value: 95000, unit: 'currency', tone: 'neutral' }, known)).toBe(true);
    expect(highlightIsGrounded({ label: 'Used', value: 39, unit: 'percent', tone: 'warn' }, known)).toBe(true);
    expect(highlightIsGrounded({ label: 'Days left', value: 18, unit: 'number', tone: 'neutral' }, known)).toBe(true);
  });

  it('withholds a tile the data does not contain', () => {
    expect(highlightIsGrounded({ label: 'Spent', value: 7300, unit: 'currency', tone: 'neutral' }, known)).toBe(false);
    expect(highlightIsGrounded({ label: 'Used', value: 71, unit: 'percent', tone: 'warn' }, known)).toBe(false);
  });
});

describe('charts', () => {
  const known = collectFigures({ categories: [{ spent: 4237, percentOfBudget: 39 }, { spent: 5200, percentOfBudget: 87 }] });

  it('passes a chart of values from the data', () => {
    expect(chartIsGrounded({
      title: 'Top', unit: 'currency', points: [{ label: 'A', value: 4237 }, { label: 'B', value: 5200 }],
    }, known)).toBe(true);
    expect(chartIsGrounded({
      title: 'Used', unit: 'percent', points: [{ label: 'A', value: 39 }, { label: 'B', value: 87 }],
    }, known)).toBe(true);
  });

  it('fails a chart with any value that is not', () => {
    expect(chartIsGrounded({
      title: 'Top', unit: 'currency', points: [{ label: 'A', value: 4237 }, { label: 'B', value: 5000 }],
    }, known)).toBe(false);
  });
});

describe('an invented amount rarely passes by coincidence', () => {
  it('rejects most random amounts against a realistic snapshot', () => {
    // A realistic month: seven months of ledger across eight categories, so the
    // snapshot carries a few hundred real figures for an invented one to
    // collide with.
    let seed = 99;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const cats = ['groceries', 'eating_out', 'transport', 'shopping', 'entertainment', 'medical', 'personal_care'];
    const items: ExpenseItem[] = [];
    for (let m = 3; m <= 9; m += 1) {
      const month = `2026-${String(m).padStart(2, '0')}`;
      items.push({ id: `r${m}`, date: `${month}-01`, category: 'rent', amount: 22000 });
      for (let d = 1; d <= 28; d += 1) {
        for (const c of cats) {
          if (rand() < 0.25) {
            items.push({ id: `${month}${d}${c}`, date: `${month}-${String(d).padStart(2, '0')}`, category: c, amount: Math.round(200 + rand() * 2500) });
          }
        }
      }
    }
    const snapshot = buildSnapshot({
      items, cats: mergedCats({ needs: [], wants: [], save: [] }),
      budgetStore: { '2026-09': { income: '95000', n: '50', w: '30', s: '20', vals: { rent: 22000, groceries: 11000, eating_out: 6000 } } },
      month: '2026-09', currency: 'INR', now: new Date(2026, 8, 20, 12),
    });
    const known = collectFigures(snapshot);
    expect(known.money.length).toBeGreaterThan(40);

    // Invented amounts as a model would write them: exact, or rounded to tens
    // or hundreds, spread log-uniformly from 100 to 100,000.
    let passed = 0;
    const trials = 600;
    for (let i = 0; i < trials; i += 1) {
      const raw = 10 ** (2 + rand() * 3);
      const style = i % 3;
      const amount = style === 0 ? Math.round(raw) : style === 1 ? Math.round(raw / 10) * 10 : Math.round(raw / 100) * 100;
      const text = `You spent ₹${amount.toLocaleString('en-IN')} on it.`;
      if (checkAnswer(text, known).unmatched.length === 0) passed += 1;
    }
    // Measured at 6.8% when written; guarded at 15% so the check keeps meaning.
    expect(passed / trials).toBeLessThan(0.15);
  });
});

describe('signed, typed and source-bound evidence', () => {
  it('does not validate the opposite sign or a day count as a percentage', () => {
    const known = collectFigures({ netCashFlow: -500, daysRemaining: 18, savingsRatePct: 20 });
    expect(highlightIsGrounded({ label: 'Cash flow', value: 500, unit: 'currency', tone: 'neutral' }, known)).toBe(false);
    expect(highlightIsGrounded({ label: 'Cash flow', value: -500, unit: 'currency', tone: 'neutral' }, known)).toBe(true);
    expect(highlightIsGrounded({ label: 'Savings rate', value: 18, unit: 'percent', tone: 'neutral' }, known)).toBe(false);
    expect(checkAnswer('Cash flow is ₹500.', known).unmatched).toEqual(['₹500']);
    expect(checkAnswer('Cash flow is −₹500.', known).unmatched).toEqual([]);
  });

  it.each(['−₹500', '₹-500', 'INR -500', '-500 INR'])('reads the sign of %s', (text) => {
    expect(amountsIn(text)[0].value).toBe(-500);
  });

  it('checks zero amounts in prose too', () => {
    expect(checkAnswer('You spent ₹0.', collectFigures({ spent: 100 })).unmatched).toEqual(['₹0']);
    expect(checkAnswer('You spent ₹0.', collectFigures({ spent: 0 })).unmatched).toEqual([]);
  });

  it('requires exact visual amounts rather than a half-percent coincidence', () => {
    const known = collectFigures({ income: 100000 });
    expect(highlightIsGrounded({ label: 'Income', value: 100400, unit: 'currency', tone: 'neutral' }, known)).toBe(false);
  });

  it('checks path, value and unit together', () => {
    const known = collectFigures({ income: 5000, spent: 300, daysRemaining: 18 });
    const tile = { label: 'Spent', value: 300, unit: 'currency' as const, tone: 'neutral' as const };
    expect(highlightIsGrounded({ ...tile, source: 'data.spent' }, known, true)).toBe(true);
    expect(highlightIsGrounded({ ...tile, source: 'data.income' }, known, true)).toBe(false);
    expect(highlightIsGrounded(tile, known, true)).toBe(false);
    expect(highlightIsGrounded({ ...tile, source: '__proto__' }, known, true)).toBe(false);
    expect(chartIsGrounded({ title: 'Days', unit: 'number', points: [{ label: 'Remaining', value: 18, source: 'data.daysRemaining' }] }, known, true)).toBe(true);
  });
});

describe('checking percentages against the data', () => {
  const known = collectFigures({
    income: 95000, spentOnNeedsAndWants: 30236, savingsRatePct: 20, percentOfBudgetUsed: 47.3,
    changeVsPreviousMonthPct: -12.4, daysRemaining: 18,
    categories: [
      { name: 'Groceries', budget: 11000, spent: 4237, percentOfBudget: 39 },
      { name: 'Eating Out', budget: 6000, spent: 5200, percentOfBudget: 87 },
    ],
  });

  it('reads percentages, including the word forms, but not percentage points', () => {
    expect(percentagesIn('Up 12%, then 4.5 per cent, then 7 percent; 3 percentage points.').map((p) => p.value)).toEqual([12, 4.5, 7]);
  });

  it('passes a percentage the data holds, at the precision it was written to', () => {
    expect(checkAnswer('You have used 47% of your budget.', known)).toEqual({ checked: 1, workedOut: 0, unmatched: [] });
    expect(checkAnswer('You have used 47.3% of your budget.', known).unmatched).toEqual([]);
    expect(checkAnswer('Groceries used 39 per cent of the budget.', known).unmatched).toEqual([]);
    // The sign is said in words.
    expect(checkAnswer('Spending is down 12% on last month.', known).unmatched).toEqual([]);
  });

  it('names a percentage the data does not hold, the same way as an amount', () => {
    expect(checkAnswer('You saved 35% of your income this month.', known)).toEqual({ checked: 1, workedOut: 0, unmatched: ['35%'] });
  });

  it('allows rounding, but not a different figure', () => {
    // 47.3 is not 49, and not 47.9 either: a decimal is a claim to that decimal.
    expect(checkAnswer('You have used 49% of your budget.', known).unmatched).toEqual(['49%']);
    expect(checkAnswer('You have used 47.9% of your budget.', known).unmatched).toEqual(['47.9%']);
    // A round ten may be a rounding, within limits.
    expect(checkAnswer('You save about 40% of your income.', collectFigures({ savingsRatePct: 38.2 })).unmatched).toEqual([]);
    expect(checkAnswer('You save 10% of your income.', collectFigures({ savingsRatePct: 7.6 })).unmatched).toEqual(['10%']);
  });

  it('passes a percentage worked out on the same line', () => {
    const lines = [
      'Eating Out is ₹5,200 of ₹6,000, so 86.7% of its budget.',
      '₹4,237 of your ₹30,236 went on groceries: 14%.',
      'Eating Out went from ₹6,000 to ₹5,200, down 13.3%.',
      'You have used 39% of the groceries budget, so 61% is left.',
      '18 of 30 days are left, 60% of the month.',
    ];
    for (const line of lines) expect(checkAnswer(line, known).unmatched, line).toEqual([]);
    expect(checkAnswer(lines[0], known)).toEqual({ checked: 3, workedOut: 1, unmatched: [] });
  });

  it('reports a worked-out percentage whose working is not shown', () => {
    expect(checkAnswer('Groceries are 14% of your spending.', known).unmatched).toEqual(['14%']);
  });

  it('does not let an invented percentage vouch for itself through the amount it produced', () => {
    // ₹35,150 really is 37% of ₹95,000, but 37% is nowhere in the data, so
    // neither it nor the amount resting on it traces to the records.
    const r = checkAnswer('You save 37% of your ₹95,000 income, which is ₹35,150.', known);
    expect(r).toEqual({ checked: 3, workedOut: 0, unmatched: ['₹35,150', '37%'] });
  });

  it('keeps the same-line rule for percentages', () => {
    const answer = 'Eating Out is ₹5,200 of a ₹6,000 budget.\nThat is 86.7% of it.';
    expect(checkAnswer(answer, known).unmatched).toEqual(['86.7%']);
  });
});

describe('percentages that are not claims about the user', () => {
  const known = collectFigures({ income: 95000, categories: [{ spent: 5200, budget: 6000 }] });

  it('does not name the parts of a named split, but still checks the user’s figure beside it', () => {
    const answer = 'The 50/30/20 rule splits income three ways:\n- 50% on needs\n- 30% on wants\n- 20% on savings';
    expect(checkAnswer(answer, known)).toEqual({ checked: 0, workedOut: 0, unmatched: [] });
    expect(checkAnswer(`${answer}\nYou are at 62% on needs.`, known).unmatched).toEqual(['62%']);
  });

  it('does not name rates and well-known constants', () => {
    const lines = [
      'Inflation of 6% halves what money buys in about 12 years.',
      'A fixed deposit paying 7% interest is safer.',
      'Returns of 12% p.a. are not guaranteed.',
      'Equity has returned about 11% a year over long periods.',
      'Most services carry 18% GST.',
      'The 4% rule is a guide for withdrawals in retirement.',
      'An interest rate of 9.5% on the loan.',
    ];
    for (const line of lines) expect(checkAnswer(line, known), line).toEqual({ checked: 0, workedOut: 0, unmatched: [] });
  });

  it('checks a part’s value wherever the split is not spelled out (review-1)', () => {
    const claims = [
      'Use the 50/30/20 rule.\n30% of your income went to dining out.',
      'Use the 50/30/20 rule. Last month 30% of your income went to dining out.',
      'Use the 50/30/20 rule:\n- 30% of your income went to dining out.',
      'Under the 50/30/20 rule, you spent 30% on wants, right on target.',
    ];
    for (const a of claims) expect(checkAnswer(a, known).unmatched, a).toEqual(['30%']);
    // Each part is taken once, and the parts are not working for a claim
    // beside them: this second 30% would otherwise pass as 50% − 20%.
    const twice = 'The 50/30/20 rule: 50% needs, 30% wants, 20% savings. You spent 30% on wants.';
    expect(checkAnswer(twice, known)).toEqual({ checked: 1, workedOut: 0, unmatched: ['30%'] });
  });

  it('does not let the word "rule" vouch for a figure near it (review-1)', () => {
    for (const a of ['Under the 50/30/20 rule, 41% went to wants.', 'Under the rule, 41% went to wants.', '41% breaks the rule.']) {
      expect(checkAnswer(a, known).unmatched, a).toEqual(['41%']);
    }
  });

  it('still lets an answer spell a split out, on its line or in the list under it (review-1)', () => {
    const spelled = [
      'The 50/30/20 rule puts 50% on needs, 30% on wants and 20% on savings.',
      'Try a 50%/30%/20% split.',
      'A 70-20-10 budget: 70% to living costs, 20% to savings and 10% to giving.',
      'The 50/30/20 rule:\n\n1. 50% on needs\n2. 30% on wants\n3. 20% on savings',
      'The 4 per cent rule is a guide for withdrawals.',
    ];
    for (const a of spelled) expect(checkAnswer(a, known), a).toEqual({ checked: 0, workedOut: 0, unmatched: [] });
    // The user's figures beside the rule's parts are still checked.
    const against = 'Against the 50/30/20 rule:\n- Needs: 50% (yours: 62%)\n- Wants: 30% (yours: 25%)\n- Savings: 20% (yours: 13%)';
    expect(checkAnswer(against, known).unmatched).toEqual(['62%', '25%', '13%']);
    // And the parts still scale an amount on their line.
    const applied = 'The 50/30/20 rule on your ₹95,000: 50% (₹47,500) on needs, 30% (₹28,500) on wants, 20% (₹19,000) on savings.';
    expect(checkAnswer(applied, known)).toEqual({ checked: 4, workedOut: 3, unmatched: [] });
  });

  it('still checks a change or share that only sounds like a rate', () => {
    expect(checkAnswer('Your spending rose 12% from a year ago.', known).unmatched).toEqual(['12%']);
    expect(checkAnswer('You save 12% of your annual income.', known).unmatched).toEqual(['12%']);
    expect(checkAnswer('Your after-tax income rose 12%.', known).unmatched).toEqual(['12%']);
  });
});

describe('figures the user typed', () => {
  const known = collectFigures({ income: 95000, categories: [{ name: 'Eating Out', spent: 5200 }] });

  it('are the user’s to quote: neither checked nor named, and usable as working', () => {
    const answer = 'A ₹50,000 phone is 53% of your ₹95,000 income.';
    expect(checkAnswer(answer, known, 'Can I afford a 50k phone?')).toEqual({ checked: 2, workedOut: 1, unmatched: [] });
    // Without the question, both the amount and the share built on it are named.
    expect(checkAnswer(answer, known).unmatched).toEqual(['₹50,000', '53%']);
  });

  it('includes a rate or a cut the user named', () => {
    const answer = 'Cutting your ₹5,200 dining by 15% saves ₹780.';
    expect(checkAnswer(answer, known, 'What if I cut dining by 15%?')).toEqual({ checked: 2, workedOut: 1, unmatched: [] });
    expect(checkAnswer(answer, known).unmatched).toEqual(['₹780', '15%']);
  });

  it('reads the user’s digits in any script the assistant answers in', () => {
    expect(checkAnswer('₹50,000 का फ़ोन', known, '५०,००० का फ़ोन ले सकता हूँ?').unmatched).toEqual([]);
  });
});

describe('an invented percentage rarely passes by coincidence', () => {
  it('rejects most random percentages against a realistic snapshot', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const cats = ['groceries', 'eating_out', 'transport', 'shopping', 'entertainment', 'medical', 'personal_care'];
    const items: ExpenseItem[] = [];
    for (let m = 7; m <= 9; m += 1) {
      const month = `2026-${String(m).padStart(2, '0')}`;
      for (let d = 1; d <= 28; d += 1) {
        for (const c of cats) {
          if (rand() < 0.25) items.push({ id: `${month}${d}${c}`, date: `${month}-${String(d).padStart(2, '0')}`, category: c, amount: Math.round(200 + rand() * 2500) });
        }
      }
    }
    const snapshot = buildSnapshot({
      items, cats: mergedCats({ needs: [], wants: [], save: [] }),
      budgetStore: { '2026-09': { income: '95000', n: '50', w: '30', s: '20', vals: { groceries: 11000, eating_out: 6000, transport: 4000 } } },
      month: '2026-09', currency: 'INR', now: new Date(2026, 8, 20, 12),
    });
    const known = collectFigures(snapshot);
    expect(known.percentages.length).toBeGreaterThan(3);
    let passed = 0;
    const trials = 600;
    for (let i = 0; i < trials; i += 1) {
      const pct = i % 2 ? Math.round(1 + rand() * 98) : Math.round((1 + rand() * 98) * 10) / 10;
      if (checkAnswer(`You have used ${pct}% of it.`, known).unmatched.length === 0) passed += 1;
    }
    expect(passed / trials).toBeLessThan(0.15);
  });
});
