import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { store } from '../tools/lib/storage';
import { currencySym, CURRENCY_CODES } from '../tools/lib/format';
import { loadMarket, marketFor, MARKET_LIST, isMarketId, type MarketId } from '../tools/lib/markets';
import { seedOnboarding } from '../tools/lib/onboarding';
import { Wordmark } from '../components/Wordmark';
import AppearanceMenu from '../components/AppearanceMenu';
import { AmountInput } from '../tools/ui/AmountInput';
import { plainAmount } from '../tools/lib/formula';
import { budgetLinked, setBudgetLinked } from '../tools/lib/budgetLink';

/**
 * First-run onboarding — a calm, ~60-second setup that POPULATES the dashboard.
 *
 * It collects only what meaningfully lights up the dashboard, then writes to the
 * exact same storage shapes the tools use (fx_bb_data, fx_goals, fx_currency)
 * while preserving existing plans. Every figure is editable in its tool. No
 * long forms, one decision per step, everything skippable, never a dead end.
 */

interface Form {
  code: string;
  income: string;
  savings: string;
  market: MarketId;
  goalName: string;
  goalTarget: string;
  goalYears: string;
  /** The Expense Tracker choice, or null while the user has not made one. */
  linked: boolean | null;
}

// Through the shared amount grammar (lib/formula): "50,000", "₹1,50,000" and
// "40000+5000" all read; "1,5" is refused rather than read as 15.
const num = (v: string) => {
  const n = Number(plainAmount(String(v ?? '')));
  return Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : 0;
};

// Steps: 0 income · 1 emergency contribution · 2 tracker · 3 market · 4 goal · 5 done.
const INPUT_STEPS = 5; // steps that count toward the progress bar
const GOAL_STEP = 4;
const DONE_STEP = 5;

export default function Onboarding() {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Form>(() => {
    const market = loadMarket();
    // A currency never chosen starts as the guessed market's own, so the first
    // run never pairs one country's rules with another country's money.
    return {
      code: store.get('fx_currency', '') || marketFor(market).currency,
      income: '', savings: '', market, goalName: '', goalTarget: '', goalYears: '10', linked: null,
    };
  });
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [savedNotes, setSavedNotes] = useState<string[]>([]);
  const [error, setError] = useState('');

  const sym = currencySym(form.code);
  const income = num(form.income);
  const savings = num(form.savings);
  const savingsRate = income > 0 && savings > 0 ? Math.round((savings / income) * 100) : 0;

  useEffect(() => {
    document.title = 'Welcome — FinatriX';
  }, []);

  // Move focus to the step so screen readers announce it and keyboard users land in place.
  useEffect(() => {
    if (step === 0 || step === 1) firstFieldRef.current?.focus();
    else headingRef.current?.focus();
  }, [step]);

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));

  function persist(skipGoal: boolean) {
    const notes = seedOnboarding({ ...form, income, savings, goalName: skipGoal ? '' : form.goalName, goalTarget: num(form.goalTarget), goalYears: num(form.goalYears) });
    // Written only when the user picked something different: a skipped step,
    // or a repeat run on a second device, leaves the synced choice alone.
    if (form.linked != null && form.linked !== budgetLinked()) {
      setBudgetLinked(form.linked);
      if (!form.linked) notes.push('Expense Tracker is set to track expenses only.');
    }
    setSavedNotes(notes);
  }

  function finish(skipGoal = false) {
    if (!skipGoal && (form.goalName.trim() || form.goalTarget.trim()) && (!form.goalName.trim() || num(form.goalTarget) < 1000 || !Number.isInteger(num(form.goalYears)) || num(form.goalYears) < 1 || num(form.goalYears) > 40)) {
      setError('Give your goal a name, a target of at least 1,000 and a whole-year deadline from 1 to 40, or skip this step.');
      return;
    }
    setError('');
    persist(skipGoal);
    setStep(DONE_STEP);
  }

  const savingsPlain = plainAmount(form.savings);
  // Why Continue is greyed out, said in words (m70) and linked to the button.
  const incomeRaw = form.income.trim();
  const incomePlain = plainAmount(incomeRaw);
  const incomeProblem = incomeRaw === ''
    ? 'Enter your monthly income to continue.'
    : /[a-z]/i.test(incomeRaw) || incomePlain === ''
      ? 'Enter income as a plain number, like 50,000. Letters and notation such as 1e9 aren’t accepted.'
      : income > 0 ? '' : Number(incomePlain) > 1e12 ? 'That income is too large. Enter your monthly amount after tax.' : 'Income must be more than zero.';
  const savingsProblem = 'Enter an amount from zero to your monthly income, or leave this blank.';
  const canContinue = step === 0 ? incomeProblem === '' : step === 1 ? (form.savings.trim() === '' || (savingsPlain !== '' && Number(savingsPlain) >= 0 && Number(savingsPlain) <= income)) : true;

  return (
    <div className="fx-onb">
      <OnbStyles />

      {/* Top bar — logo, theme, and an always-available escape (never trap). */}
      <header className="fx-onb-top">
        <Link to="/" className="fx-onb-brand" aria-label="FinatriX home">
          <Wordmark logo={22} />
        </Link>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <AppearanceMenu />
          <Link to="/tools/dashboard" className="fx-onb-skip">Skip for now</Link>
        </div>
      </header>

      {/* Progress */}
      {step < INPUT_STEPS && (
        <div className="fx-onb-progress" aria-hidden="true">
          {Array.from({ length: INPUT_STEPS }).map((_, i) => (
            <span key={i} className={i <= step ? 'is-on' : ''} />
          ))}
        </div>
      )}

      <div className="fx-onb-stage">
        {/* ── Step 0 · Income ── */}
        {step === 0 && (
          <section className="fx-onb-step" aria-labelledby="onb-t0">
            <span className="fx-onb-eyebrow">Welcome to FinatriX</span>
            <h1 id="onb-t0" tabIndex={-1} ref={headingRef}>Let’s build your money picture.</h1>
            <p className="fx-onb-sub">Start with a few details you know. Existing budgets and goals are kept when you repeat setup. Guest records stay on this device; signed-in finance records also sync.</p>
            <label className="fx-onb-field">
              <span>Monthly income (after tax)</span>
              <div className="fx-onb-amount">
                <span className="fx-onb-sym">{sym}</span>
                <AmountInput
                  id="onb-income"
                  className=""
                  sym={sym}
                  inputRef={firstFieldRef}
                  placeholder="50,000"
                  value={form.income}
                  onChange={(v) => set({ income: v })}
                  onKeyDown={(e) => { if (e.key === 'Enter' && canContinue) setStep(1); }}
                  describedBy="onb-cur"
                />
                <select id="onb-cur" aria-label="Currency" value={form.code} onChange={(e) => set({ code: e.target.value })}>
                  {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <span className="fx-onb-hint">{form.code} ({sym}) · used across every FinatriX tool</span>
            </label>
          </section>
        )}

        {/* ── Step 1 · Savings ── */}
        {step === 1 && (
          <section className="fx-onb-step" aria-labelledby="onb-t1">
            <span className="fx-onb-eyebrow">Step 2 of 5</span>
            <h1 id="onb-t1" tabIndex={-1} ref={headingRef}>What can you set aside for emergencies?</h1>
            <p className="fx-onb-sub">An optional monthly contribution to your emergency savings. This is a budget allocation, not a record of money already saved.</p>
            <label className="fx-onb-field">
              <span>Planned monthly emergency savings</span>
              <div className="fx-onb-amount">
                <span className="fx-onb-sym">{sym}</span>
                <AmountInput
                  id="onb-savings"
                  className=""
                  sym={sym}
                  inputRef={firstFieldRef}
                  placeholder={income > 0 ? String(Math.round(income * 0.2)) : '10,000'}
                  value={form.savings}
                  onChange={(v) => set({ savings: v })}
                  onKeyDown={(e) => { if (e.key === 'Enter' && canContinue) setStep(2); }}
                />
              </div>
              <span className="fx-onb-hint">
                {savingsRate > 0
                  ? `That’s ${savingsRate}% of your entered income. Keep enough for your essential bills.`
                  : 'Leave blank if you would like to decide later.'}
              </span>
            </label>
          </section>
        )}

        {/* ── Step 2 · Expense Tracker ── */}
        {step === 2 && (
          <section className="fx-onb-step" aria-labelledby="onb-tt">
            <span className="fx-onb-eyebrow">Step 3 of 5 · optional</span>
            <h1 id="onb-tt" tabIndex={-1} ref={headingRef}>How should your Expense Tracker work?</h1>
            <p className="fx-onb-sub">You can change this any time in Expense Tracker.</p>
            <div className="fx-onb-choices" role="radiogroup" aria-labelledby="onb-tt">
              {([
                { linked: true, label: 'Linked to budget', desc: 'See what is left of your plan, category by category.' },
                { linked: false, label: 'Track expenses only', desc: 'Totals, categories and trends. No budget.' },
              ] as const).map((o) => {
                const on = (form.linked ?? budgetLinked()) === o.linked;
                return (
                  <label key={o.label} className={`fx-onb-choice${on ? ' is-sel' : ''}`}>
                    <input type="radio" name="onb-tracker" className="sr-only" checked={on} onChange={() => set({ linked: o.linked })} />
                    <span className="fx-onb-choice-l">{o.label}</span>
                    <span className="fx-onb-choice-d">{o.desc}</span>
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {/* ── Step 3 · Market ── */}
        {step === 3 && (
          <section className="fx-onb-step" aria-labelledby="onb-t2">
            <span className="fx-onb-eyebrow">Step 4 of 5 · optional</span>
            <h1 id="onb-t2" tabIndex={-1} ref={headingRef}>Which market should your tools use?</h1>
            <p className="fx-onb-sub">This selects the available instruments, tax assumptions and benchmarks. Choose it separately from display currency. Review the assumptions in each tool.</p>
            <label className="fx-onb-field"><span>Market</span><select className="fx-onb-text" value={form.market} onChange={e => { if (isMarketId(e.target.value)) set({ market: e.target.value }); }}>{MARKET_LIST.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          </section>
        )}

        {/* ── Step 4 · Goal ── */}
        {step === GOAL_STEP && (
          <section className="fx-onb-step" aria-labelledby="onb-t3">
            <span className="fx-onb-eyebrow">Step 5 of 5 · optional</span>
            <h1 id="onb-t3" tabIndex={-1} ref={headingRef}>What are you saving toward?</h1>
            <p className="fx-onb-sub">Name a goal to estimate a monthly contribution. You can compare deadlines in Goal Planner. No investment profile is created during setup.</p>
            <label className="fx-onb-field">
              <span>Goal</span>
              <input className="fx-onb-text" autoComplete="off" maxLength={40} placeholder="e.g. House down payment" value={form.goalName} onChange={(e) => set({ goalName: e.target.value })} />
            </label>
            <div className="fx-onb-row">
              <label className="fx-onb-field">
                <span>Target amount</span>
                <div className="fx-onb-amount sm">
                  <span className="fx-onb-sym">{sym}</span>
                  <AmountInput id="onb-goal-target" className="" sym={sym} placeholder="20,00,000" value={form.goalTarget} onChange={(v) => set({ goalTarget: v })} />
                </div>
              </label>
              <label className="fx-onb-field" style={{ maxWidth: 130 }}>
                <span>In how many years</span>
                <input className="fx-onb-text" inputMode="numeric" autoComplete="off" placeholder="10" value={form.goalYears} onChange={(e) => set({ goalYears: e.target.value })} />
              </label>
            </div>
          </section>
        )}

        {/* ── Step 5 · Done ── */}
        {step === DONE_STEP && (
          <section className="fx-onb-step fx-onb-done" aria-labelledby="onb-t4">
            <div className="fx-onb-check" aria-hidden="true">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            </div>
            <h1 id="onb-t4" tabIndex={-1} ref={headingRef}>Your dashboard is ready.</h1>
            <p className="fx-onb-sub">
              {savedNotes.join(' ') || 'Add your numbers whenever you’re ready.'}
            </p>
            <Link to="/tools/dashboard" className="fx-btn-gold fx-onb-cta">
              See my dashboard
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </Link>
          </section>
        )}
      </div>
      {error && <p role="alert" style={{ maxWidth: 560, margin: '12px auto', color: 'var(--ink-2)' }}>{error}</p>}
      {step < 2 && !canContinue && (
        <p id="onb-why" role={(step === 0 ? incomeRaw : form.savings.trim()) === '' ? undefined : 'alert'} style={{ textAlign: 'center', color: 'var(--ink-2)' }}>
          {step === 0 ? incomeProblem : savingsProblem}
        </p>
      )}
      {step < INPUT_STEPS && <p style={{ textAlign: 'center', fontSize: 14, color: 'var(--ink-2)', margin: '4px 0 18px' }}>Need a hand? <Link to="/tools/dashboard?help=setup" className="fx-inline-link" style={{ color: 'var(--accent-text)' }}>Open setup help in chat</Link></p>}

      {/* Footer nav */}
      {step < INPUT_STEPS && (
        <nav className="fx-onb-nav" aria-label="Onboarding navigation">
          <button type="button" className="fx-onb-back" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}>
            Back
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {step >= 2 && (
              <button
                type="button"
                className="fx-onb-back"
                onClick={() => {
                  if (step === GOAL_STEP) { finish(true); return; }
                  // Skipping the tracker question keeps what is set: linked, for someone new.
                  if (step === 2) set({ linked: null });
                  setStep((s) => s + 1);
                }}
              >
                Skip
              </button>
            )}
            <button
              type="button"
              className="fx-btn-gold fx-onb-next"
              disabled={!canContinue}
              aria-describedby={step < 2 && !canContinue ? 'onb-why' : undefined}
              onClick={() => (step === GOAL_STEP ? finish() : setStep((s) => s + 1))}
            >
              {step === GOAL_STEP ? 'Finish' : 'Continue'}
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}

function OnbStyles() {
  return (
    <style>{`
      .fx-onb { min-height: calc(100dvh - var(--fx-safe-top)); background: var(--surface-base); color: var(--ink); display: flex; flex-direction: column; padding: 0 20px calc(var(--fx-safe-bottom) + 20px); }
      .fx-onb-top { display: flex; align-items: center; justify-content: space-between; height: 60px; max-width: 560px; width: 100%; margin: 0 auto; }
      .fx-onb-brand { display: inline-flex; align-items: center; border-radius: 12px; color: var(--ink); text-decoration: none; }
      .fx-onb-skip { display: inline-flex; align-items: center; min-height: 44px; padding: 0 4px; font-size: 14px; font-weight: 500; color: var(--ink-2); text-decoration: none; transition: color .15s var(--ease-out); }
      @media (hover: hover) and (pointer: fine) {
      .fx-onb-skip:hover { color: var(--ink); } }

      .fx-onb-progress { display: flex; gap: 6px; max-width: 560px; width: 100%; margin: 8px auto 0; }
      .fx-onb-progress > span { height: 4px; flex: 1; border-radius: 980px; background: var(--hairline-2); overflow: hidden; transition: background 300ms var(--ease-out); }
      .fx-onb-progress > span.is-on { background: linear-gradient(90deg,#EAD27E,#C9A23C); }

      .fx-onb-stage { flex: 1; display: flex; align-items: center; justify-content: center; max-width: 560px; width: 100%; margin: 0 auto; padding: 24px 0; }
      .fx-onb-step { width: 100%; animation: onbIn 300ms var(--ease-standard) both; }
      @keyframes onbIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { .fx-onb-step { animation: none; } }

      .fx-onb-eyebrow { font-family: 'Geist Mono', ui-monospace, monospace; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .14em; color: var(--accent-text); }
      .fx-onb-step h1 { font-size: clamp(24px, 4.2vw, 33px); font-weight: 700; letter-spacing: -.03em; line-height: 1.1; margin: 12px 0 0; color: var(--ink); outline: none; }
      .fx-onb-sub { font-size: 15px; line-height: 1.6; color: var(--ink-2); margin: 12px 0 26px; max-width: 460px; }

      .fx-onb-field { display: block; margin-bottom: 16px; }
      .fx-onb-field > span { display: block; font-size: 12px; font-weight: 600; letter-spacing: .02em; color: var(--ink-2); margin-bottom: 8px; }
      .fx-onb-hint { display: block; font-size: 12.5px; color: var(--ink-3); margin-top: 9px; font-weight: 400; letter-spacing: 0; }

      .fx-onb-amount { display: flex; align-items: center; gap: 4px; border: 1px solid var(--hairline); background: var(--tile-bg); border-radius: 16px; padding: 4px 8px 4px 16px; transition: border-color .2s ease, box-shadow .2s ease; }
      .fx-onb-amount:focus-within { border-color: hsl(var(--accent)); box-shadow: 0 0 0 3px rgba(212,175,55,.14); }
      .fx-onb-amount.sm { border-radius: 12px; padding: 2px 6px 2px 12px; }
      .fx-onb-sym { font-size: 22px; font-weight: 600; color: var(--ink-3); }
      .fx-onb-amount.sm .fx-onb-sym { font-size: 16px; }
      .fx-onb-amount input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--ink); font-size: 26px; font-weight: 700; letter-spacing: -.02em; padding: 10px 6px; font-family: inherit; }
      .fx-onb-amount.sm input { font-size: 18px; padding: 9px 4px; }
      .fx-onb-amount { flex-wrap: wrap; }
      .fx-onb-amount .fx-amt-hint { order: 1; flex: 0 0 100%; margin: 0 0 6px; padding: 0 6px; font-size: 12.5px; font-weight: 600; color: var(--ink-2); }
      .fx-onb-amount .fx-amt-hint.is-bad { color: var(--red, #d70015); }
      .fx-onb-amount select { border: 0; background: var(--surface-2); color: var(--ink-2); font-size: max(13px, var(--field-min-fs)); font-weight: 600; border-radius: 12px; padding: 8px 8px; cursor: pointer; font-family: inherit; }
      @media (pointer: coarse) { .fx-onb-amount select { min-height: 44px; } }
      .fx-onb-text { width: 100%; border: 1px solid var(--hairline); background: var(--tile-bg); border-radius: 14px; padding: 14px 16px; color: var(--ink); font-size: 16px; font-family: inherit; outline: none; transition: border-color .2s ease, box-shadow .2s ease; }
      .fx-onb-text:focus { border-color: hsl(var(--accent)); box-shadow: 0 0 0 3px rgba(212,175,55,.14); }
      .fx-onb-row { display: flex; gap: 12px; }
      .fx-onb-row .fx-onb-field { flex: 1; }

      .fx-onb-choices { display: flex; flex-direction: column; gap: 10px; }
      .fx-onb-choice { text-align: left; border: 1px solid var(--hairline); background: var(--tile-bg); border-radius: 16px; padding: 16px 18px; cursor: pointer; transition: border-color .2s ease, background .2s ease, transform .2s var(--ease-out); display: flex; flex-direction: column; gap: 3px; }
      @media (hover: hover) and (pointer: fine) {
      .fx-onb-choice:hover { border-color: var(--btn-ghost-border-hover); transform: translateY(-1px); } }
      .fx-onb-choice.is-sel { border-color: hsl(var(--accent)); background: var(--accent-bg); box-shadow: 0 0 0 3px rgba(212,175,55,.12); }
      .fx-onb-choice:focus-within { outline: 2px solid hsl(var(--accent)); outline-offset: 2px; }
      .fx-onb-choice-l { font-size: 15.5px; font-weight: 650; color: var(--ink); }
      .fx-onb-choice-d { font-size: 13px; color: var(--ink-2); }

      .fx-onb-nav { display: flex; align-items: center; justify-content: space-between; max-width: 560px; width: 100%; margin: 0 auto; padding: 8px 0 4px; }
      .fx-onb-back { background: none; border: 0; color: var(--ink-3); font-size: 13px; font-weight: 500; cursor: pointer; padding: 10px 6px; transition: color .2s ease; font-family: inherit; }
      @media (hover: hover) and (pointer: fine) {
      .fx-onb-back:hover:not(:disabled) { color: var(--ink); } }
      .fx-onb-back:disabled { opacity: 0; pointer-events: none; }
      .fx-onb-next { font-size: 15px; font-weight: 600; min-height: 48px; padding: 0 26px; border-radius: 980px; display: inline-flex; align-items: center; gap: 8px; }
      .fx-onb-next:disabled { opacity: .45; cursor: not-allowed; }

      .fx-onb-done { text-align: center; display: flex; flex-direction: column; align-items: center; }
      .fx-onb-check { width: 62px; height: 62px; border-radius: 50%; display: grid; place-items: center; color: #1a1400; background: linear-gradient(150deg,#F0D779,#C49B2E); box-shadow: 0 14px 40px -12px rgba(212,175,55,.6); margin-bottom: 22px; animation: onbPop 300ms var(--ease-spring) both; }
      @keyframes onbPop { from { opacity: 0; transform: scale(.6); } to { opacity: 1; transform: scale(1); } }
      @media (prefers-reduced-motion: reduce) { .fx-onb-check { animation: none; } }
      .fx-onb-done .fx-onb-sub { margin-left: auto; margin-right: auto; }
      .fx-onb-cta { font-size: 15px; font-weight: 600; min-height: 48px; padding: 0 30px; border-radius: 980px; display: inline-flex; align-items: center; gap: 9px; text-decoration: none; }

      @media (max-width: 480px) {
        .fx-onb-row { flex-direction: column; gap: 0; }
        .fx-onb-row .fx-onb-field { max-width: none !important; }
      }
    `}</style>
  );
}
