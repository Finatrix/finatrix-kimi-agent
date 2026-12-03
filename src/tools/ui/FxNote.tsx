import { useState, type CSSProperties } from 'react';
import { FX_SOURCE } from '../../shared/fxFeed';
import {
  BASELINE_RATES, convert, effectiveRates, hasRate, isStale,
  loadLiveRates, loadRateOverrides, ratesAreLive, ratesAsOf, ratesDateLabel, saveRateOverride,
} from '../lib/fx';
import { currencySym } from '../lib/format';
import { plainRate } from '../lib/formula';
import { AmountInput } from './AmountInput';

/**
 * The credit the live source's terms require wherever its rates are used.
 * Renders nothing while the built-in table is in use.
 */
export function FxAttribution({ live = ratesAreLive() }: { live?: boolean }) {
  if (!live) return null;
  return (
    <a
      className="fx-inline-link"
      href={FX_SOURCE.url}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: 'var(--ink2)' }}
    >
      {FX_SOURCE.label}
    </a>
  );
}

/**
 * One line naming the rates behind a converted figure: their date, whether
 * they are live, and the source's credit.
 */
export function FxRatesLine({ style }: { style?: CSSProperties }) {
  const live = loadLiveRates();
  const isLive = ratesAreLive(live);
  const date = ratesDateLabel(ratesAsOf(live));
  return (
    <p className="note" style={{ margin: 0, ...style }}>
      {isLive ? `Converted at live rates from ${date}` : `Converted at built-in rates from ${date}`}
      {isLive && <> · <FxAttribution live /></>}
    </p>
  );
}


/**
 * What rate was used, when it was captured, and how to correct it.
 *
 * Shown whenever a total combines more than one currency. Converting money is
 * the point at which this product starts making a claim the user cannot check
 * by looking at their own screen — so the claim comes with its date attached,
 * goes visibly stale on its own schedule, and can be overruled by anyone who
 * knows better. A converted figure presented as fact, with no rate and no date,
 * would be the least trustworthy number in the app.
 */
export function FxNote({ displayCode, currencies }: { displayCode: string; currencies: string[] }) {
  const [, bump] = useState(0);
  const [editing, setEditing] = useState(false);
  const overrides = loadRateOverrides();
  const live = loadLiveRates();
  const rates = effectiveRates(overrides, live);
  const foreign = currencies.filter((c) => c !== displayCode);
  if (!foreign.length) return null;

  const isLive = ratesAreLive(live);
  const stale = isStale(new Date(), ratesAsOf(live));
  const missing = foreign.filter((c) => !hasRate(c, rates)).concat(hasRate(displayCode, rates) ? [] : [displayCode]);
  const asOf = ratesDateLabel(ratesAsOf(live));

  return (
    <aside
      className="card"
      aria-label="How currencies were converted"
      data-tour="networth-fx"
      style={{ borderColor: stale ? 'color-mix(in srgb, var(--gold) 45%, transparent)' : undefined }}
    >
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
        Converted to {displayCode}
      </div>

      <p className="note" style={{ marginBottom: missing.length || editing ? 10 : 0 }}>
        {stale ? (
          <>
            <b style={{ color: 'var(--gold)' }}>These rates are out of date.</b> They were captured on{' '}
            {asOf} and have not been refreshed since, so every converted figure below is indicative
            only. Correct any rate yourself and it will be used instead.
          </>
        ) : (
          <>
            {isLive ? 'Live mid-market rates' : 'Built-in mid-market rates'} as of {asOf}. The rate
            your bank or card actually gives you is worse, typically by 0.5–3%.
          </>
        )}
        {isLive && <> <FxAttribution live />.</>}
      </p>

      {missing.length > 0 && (
        <p className="tip tip-warn" style={{ marginBottom: 10 }}>
          No rate for {missing.join(', ')}. Balances in{' '}
          {missing.length === 1 ? 'it' : 'those'} are counted at face value rather than converted —
          add a rate below to fix the total.
        </p>
      )}

      <button
        type="button"
        className="btn btn-ghost btn-sm"
        style={{ width: 'auto' }}
        aria-expanded={editing}
        onClick={() => setEditing((v) => !v)}
      >
        {editing ? 'Done' : 'Set my own rates'}
      </button>

      {editing && (
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          {foreign.map((c) => {
            const id = `fx-rate-${c}`;
            const one = convert(1, c, displayCode, rates);
            return (
              <div key={c} className="fg" style={{ marginBottom: 0 }}>
                <label className="fl" htmlFor={id}>
                  {`1 ${c} in ${displayCode}`}
                </label>
                <RateOverrideField
                  id={id}
                  initial={one ? String(Number(one.toFixed(6))) : ''}
                  sym={currencySym(displayCode)}
                  onSave={(typed) => {
                    if (typed === null) {
                      saveRateOverride(c, null);
                    } else {
                      // The table stores units per USD; the user types the rate
                      // they care about, which is this currency against what
                      // they are reading. Convert once, here, rather than
                      // asking anyone to think in dollars.
                      const displayPerUsd = rates[displayCode] ?? BASELINE_RATES[displayCode] ?? 1;
                      saveRateOverride(c, displayPerUsd / typed);
                    }
                    bump((n) => n + 1);
                  }}
                />
                <p id={`${id}-help`} className="note" style={{ marginTop: 4 }}>
                  {overrides[c] != null
                    ? `Your own rate. Clear the field to go back to the ${isLive ? 'live' : 'built-in'} one.`
                    : `${isLive ? 'Live' : 'Built-in'} rate, ${asOf}.`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}

/**
 * One currency's own rate. Takes a sum like every other number box ("1/83.2"),
 * kept at a rate's precision. Clearing the field goes back to the live or
 * built-in rate. Anything else that is not a rate above 0 leaves the last good
 * one in place and says why, where it used to clear it without a word (m63).
 */
function RateOverrideField({ id, initial, sym, onSave }: {
  id: string;
  initial: string;
  sym: string;
  /** The typed rate, or null to go back to the live or built-in one. */
  onSave: (typed: number | null) => void;
}) {
  const [text, setText] = useState(initial);
  const [notPositive, setNotPositive] = useState(false);
  const errId = `${id}-err`;
  return (
    <>
      <AmountInput
        id={id}
        className="fi fi-sm"
        kind="rate"
        sym={sym}
        placeholder=""
        value={text}
        onChange={(v) => { setText(v); setNotPositive(false); }}
        invalid={notPositive}
        errorId={notPositive ? errId : undefined}
        describedBy={`${id}-help`}
        onBlur={() => {
          const raw = text.trim();
          if (!raw) { onSave(null); return; }
          const resolved = plainRate(raw);
          // Unreadable: AmountInput says what is wrong, and the saved rate stays.
          if (resolved === '') return;
          const typed = Number(resolved);
          if (!(typed > 0)) { setNotPositive(true); return; }
          onSave(typed);
        }}
      />
      {notPositive && <p id={errId} className="fx-amt-hint is-bad" role="alert">A rate must be more than 0.</p>}
    </>
  );
}
