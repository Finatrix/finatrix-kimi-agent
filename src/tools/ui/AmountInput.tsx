import { useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { evaluateFormula, isFormula, type FormulaKind } from '../lib/formula';

/**
 * A money field that also accepts arithmetic.
 *
 * Money is often a calculation before it is a number — a bill split four ways,
 * a receipt minus the returned item, three of the same thing. This input lets
 * the user type `120/4` and shows `= 30` under the field before anything is
 * saved, so the value they are committing to is never a surprise.
 *
 * It is deliberately `type="text"`: a `type="number"` field discards `120/4`
 * entirely (the browser reports an empty value), so there would be nothing left
 * to evaluate. `inputMode="decimal"` keeps the numeric keypad on mobile, which
 * is the part of `type="number"` that actually mattered here.
 *
 * Announcement policy — the preview only appears once an expression parses.
 * Half-typed input like `12+` renders nothing rather than an error, so the
 * polite live region never scolds someone mid-keystroke. A genuinely broken
 * expression is reported on blur, when the user has finished saying what they
 * meant.
 *
 * The component owns no value: the caller keeps the raw string and converts it
 * with `evaluateFormula` at submit time, so validation stays where the rest of
 * the form's validation already lives.
 */
export interface AmountInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Currency symbol, used to render the preview in the user's currency. */
  sym: string;
  /** Field styling hook — matches the surrounding form (`fi` or `fi-sm`). */
  className?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Rejected by the caller's own validation (e.g. an empty required field). */
  invalid?: boolean;
  /** Id of the caller's error message, merged into aria-describedby. */
  errorId?: string;
  /** Ids of the caller's standing hints (an accepted range, where a value came from), merged into aria-describedby. */
  describedBy?: string;
  placeholder?: string;
  required?: boolean;
  /** Accessible name, when there is no visible <label> pointing at this id. */
  ariaLabel?: string;
  /** Id of a visible prompt that names the field but is not a <label>. */
  ariaLabelledBy?: string;
  autoFocus?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
  /** Fired when the field gains focus. Used by MoneyField to enter draft mode. */
  onFocus?: () => void;
  /** A rate keeps its precision instead of being rounded to the cent (lib/formula). */
  kind?: FormulaKind;
}

export function AmountInput({
  id, value, onChange, sym, className = 'fi', inputRef,
  invalid = false, errorId, describedBy, placeholder = '0', required, ariaLabel, ariaLabelledBy,
  autoFocus, onKeyDown, onBlur, onFocus, kind = 'amount',
}: AmountInputProps) {
  // Set on blur only, so a partially typed formula is never an error yet.
  const [blurredValue, setBlurredValue] = useState<string | null>(null);
  const hintId = `${useId()}-amt-hint`;

  const trimmed = value.trim();
  const parsed = trimmed ? evaluateFormula(trimmed, kind) : null;
  // A parent can restore the committed value or apply a suggestion on blur.
  // Validation belongs to the exact draft that was checked, never that new value.
  const blurError = blurredValue === value && parsed && !parsed.ok ? parsed.error : null;
  const showPreview = !!parsed?.ok && isFormula(trimmed);

  /**
   * Whose job it is to say what is wrong.
   *
   * This field validates itself on blur, and the form it sits in validates on
   * submit — and for a malformed formula both of them ask `evaluateFormula`,
   * so both end up holding the SAME sentence. Submitting blurs the field on
   * the way to the button, so both fire, and the message was rendered twice:
   * once here as a polite status and once by the owner as an alert. Seen on an
   * iPhone as two identical red lines, and heard by a screen reader as the
   * same sentence read out twice.
   *
   * `errorId` is the signal: the owner passes it only while it is showing its
   * own message for this field, so that is exactly when this one stands down.
   * With no owning form (a bare AmountInput) nothing changes.
   */
  const showBlurError = !!blurError && !errorId;

  const ariaDescribedBy = [describedBy, errorId, showPreview || showBlurError ? hintId : null]
    .filter(Boolean)
    .join(' ') || undefined;

  return (
    <>
      <input
        ref={inputRef}
        id={id}
        className={className}
        // See the note above: text + decimal keypad, not a number field.
        type="text"
        inputMode="decimal"
        // Opts into the on-screen formula keys (components/KeyboardBar.tsx): the
        // decimal keypad has no operators.
        data-fx-formula=""
        enterKeyHint="done"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        required={required}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={invalid || !!blurError}
        aria-describedby={ariaDescribedBy}
        autoFocus={autoFocus}
        value={value}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          setBlurredValue(null);
          onChange(e.target.value);
        }}
        onBlur={() => {
          setBlurredValue(parsed && !parsed.ok ? value : null);
          onBlur?.();
        }}
      />
      {(showPreview || showBlurError) && (
        <div
          id={hintId}
          className={`fx-amt-hint${showBlurError ? ' is-bad' : ''}`}
          role="status"
          aria-live="polite"
        >
          {showBlurError ? blurError : `= ${sym}${formatPreview(parsed!.ok ? parsed!.value : 0, kind)}`}
        </div>
      )}
    </>
  );
}

/**
 * Preview formatting is deliberately plain — grouped digits and at most two
 * decimals, with no currency-code lookup. It sits beside the field the user is
 * typing in, not in a report, and a locale-formatted figure here would compete
 * with the total it is about to become.
 */
function formatPreview(n: number, kind: FormulaKind): string {
  // A rate of 0.005263 must not preview as 0.01.
  return n.toLocaleString(undefined, kind === 'rate' ? { maximumSignificantDigits: 6 } : { maximumFractionDigits: 2 });
}
