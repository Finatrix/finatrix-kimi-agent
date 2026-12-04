/**
 * Formula-aware amount parsing.
 *
 * Money is often arithmetic before it is a number: a bill split four ways, a
 * receipt minus the returned item, three coffees at the same price. Typing
 * `120/4` should be as valid as typing `30`.
 *
 * The evaluator is a hand-written tokenizer + recursive-descent parser over a
 * deliberately tiny grammar — numbers, `+ - * /` (with `×` and `÷` accepted as
 * typed aliases), unary sign and parentheses. Pasted spellings — "1,50,000",
 * "₹1,500", "A$20", "−", "–", "x" — are read as the same grammar (see
 * `normaliseSyntax`); they change how a number may be written, never what it
 * evaluates to. It never calls `eval`, `Function`
 * or any dynamic-code path, so there is no route from a keystroke to code
 * execution. Anything outside the grammar is refused by name rather than
 * silently coerced.
 *
 * Pure and side-effect free: the same string always produces the same result.
 */

/** The evaluated amount, plus whether the user actually typed arithmetic. */
export interface FormulaOk {
  ok: true;
  value: number;
  /** True when the input was more than a bare number — drives the live preview. */
  isExpression: boolean;
}
export interface FormulaError {
  ok: false;
  /** Sentence-cased, user-facing reason. Never a parser internal. */
  error: string;
}
export type FormulaResult = FormulaOk | FormulaError;

/** Longest expression we will parse. Well past any real receipt maths. */
const MAX_LENGTH = 120;

/** Characters the grammar accepts, before tokenizing (after `normaliseSyntax`). */
const ALLOWED = /^[0-9.,+\-*/×÷() \t]*$/;

/**
 * Western (1,500,000) or Indian (15,00,000) digit grouping, with an optional
 * decimal part. A comma anywhere else is refused, never guessed at: "1,5" is a
 * decimal comma to half of Europe and a typo for 15 to the rest, and reading it
 * either way would put a wrong amount in someone's budget.
 */
const GROUPED = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d*)?$/;

/**
 * Currency written beside a number: what the app itself shows (₹, A$, AED,
 * Rs, kr…), so a figure copied from anywhere in FinatriX can be pasted back.
 * Symbols may carry a country prefix (A$, HK$, Mex$, E£); letter marks must
 * stand alone, so "R5" is five rand but "abcR5" is still refused. Letters are
 * matched case-blind ("rs 500"), and longest first ("Rs." before "Rs").
 */
const SYMBOL_MARK = '(?:A|C|S|HK|NZ|R|US|Mex|E)?\\p{Sc}';
const WORD_MARKS = [
  'Rs.', 'Rs', 'KD', 'Rp', 'RM', 'Fr', 'kr', 'zł', 'Kč', 'Ft', 'R',
  'INR', 'USD', 'EUR', 'GBP', 'JPY', 'CNY', 'AUD', 'CAD', 'CHF', 'SGD', 'HKD', 'NZD', 'AED', 'SAR',
  'QAR', 'KWD', 'ZAR', 'BRL', 'MXN', 'RUB', 'KRW', 'TRY', 'IDR', 'MYR', 'THB', 'PHP', 'VND', 'PKR',
  'BDT', 'LKR', 'NPR', 'NGN', 'EGP', 'ILS', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF',
].sort((a, b) => b.length - a.length).map((m) => m.replace(/[.$]/g, '\\$&'));
const WORD_MARK = `(?:${WORD_MARKS.join('|')})(?!\\p{L})`;
// Capture groups instead of lookbehind: Safari before 16.4 cannot parse one,
// and a regex it cannot parse would take the whole module down with it. A
// symbol may follow a letter ("3x$5" is 3 × $5); a word mark may not.
const PREFIX_MARK = new RegExp(
  `(?:(^|[^\\p{L}])${WORD_MARK}|${SYMBOL_MARK})\\s*(?=[-+]?\\s*[\\d.(])`, 'giu');
const SUFFIX_MARK = new RegExp(`([\\d.)])\\s*(?:${SYMBOL_MARK}|${WORD_MARK})`, 'giu');
/**
 * A mark between two numbers ("2R3", "4 rs 5", "1.5kr2") belongs to neither
 * for certain, and dropping it would glue the digits into another amount (23,
 * 45, 1.52). Like "1,5", it is refused, never guessed at.
 */
const MARK_BETWEEN_NUMBERS = new RegExp(`[\\d.,]\\s*(?:(?:${SYMBOL_MARK}|${WORD_MARK})\\s*)+[\\d.,]`, 'iu');

/**
 * Input syntax people paste or type that means nothing new: the typographic
 * minus (−) and en dash (–) for "-", "x" for "×", no-break spaces, and currency
 * marks. Only the spelling changes; every value is evaluated exactly as before.
 * Grouping commas are checked per number in `tokenize`, where "1,5" can be
 * told apart from "1,500".
 */
function normaliseSyntax(src: string): string {
  return src
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/[\u00A0\u2009\u202F]/g, ' ')
    .replace(PREFIX_MARK, '$1')
    .replace(SUFFIX_MARK, '$1')
    // After the currency marks, so the x in "Mex$" is never read as a sign.
    .replace(/[xX]/g, '*');
}

const OPERATORS = new Set(['+', '-', '*', '/']);

type Token =
  | { t: 'num'; v: number }
  | { t: 'op'; v: '+' | '-' | '*' | '/' }
  | { t: '(' }
  | { t: ')' };

const ERR = {
  chars: 'Use only numbers and + − × ÷ ( ).',
  number: 'That number is not valid.',
  comma: 'Use a dot for decimals, like 1.5.',
  brackets: 'Check the brackets in this formula.',
  incomplete: 'This formula is incomplete.',
  divZero: 'Cannot divide by zero.',
  range: 'That result is not a valid amount.',
  tooLong: 'That formula is too long.',
} as const;

function tokenize(src: string): Token[] | FormulaError {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '(') { tokens.push({ t: '(' }); i++; continue; }
    if (c === ')') { tokens.push({ t: ')' }); i++; continue; }
    if (c === '×') { tokens.push({ t: 'op', v: '*' }); i++; continue; }
    if (c === '÷') { tokens.push({ t: 'op', v: '/' }); i++; continue; }
    if (OPERATORS.has(c)) { tokens.push({ t: 'op', v: c as '+' }); i++; continue; }
    if ((c >= '0' && c <= '9') || c === '.' || c === ',') {
      let j = i;
      let dots = 0;
      while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.' || src[j] === ',')) {
        if (src[j] === '.') dots++;
        j++;
      }
      const raw = src.slice(i, j);
      // `1.2.3` is a typo, not a number — refusing beats guessing.
      if (dots > 1 || raw === '.') return { ok: false, error: ERR.number };
      if (raw.includes(',') && !GROUPED.test(raw)) return { ok: false, error: ERR.comma };
      const v = Number(raw.replace(/,/g, ''));
      if (!Number.isFinite(v)) return { ok: false, error: ERR.number };
      tokens.push({ t: 'num', v });
      i = j;
      continue;
    }
    return { ok: false, error: ERR.chars };
  }
  return tokens;
}

/**
 * expr   := term (('+' | '-') term)*
 * term   := unary (('*' | '/') unary)*
 * unary  := ('+' | '-')* primary
 * primary:= number | '(' expr ')'
 */
class Parser {
  private pos = 0;
  private readonly tokens: Token[];

  // Assigned in the body rather than as a parameter property: this project
  // compiles with `erasableSyntaxOnly`, which rejects TypeScript syntax that
  // emits runtime code.
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined { return this.tokens[this.pos]; }

  parse(): number {
    const v = this.expr();
    if (this.pos !== this.tokens.length) {
      // A trailing ')' means unbalanced brackets; anything else is a dangling token.
      throw new FormulaFailure(this.peek()?.t === ')' ? ERR.brackets : ERR.incomplete);
    }
    return v;
  }

  private expr(): number {
    let left = this.term();
    for (;;) {
      const tk = this.peek();
      if (tk?.t !== 'op' || (tk.v !== '+' && tk.v !== '-')) return left;
      this.pos++;
      const right = this.term();
      left = tk.v === '+' ? left + right : left - right;
    }
  }

  private term(): number {
    let left = this.unary();
    for (;;) {
      const tk = this.peek();
      if (tk?.t !== 'op' || (tk.v !== '*' && tk.v !== '/')) return left;
      this.pos++;
      const right = this.unary();
      if (tk.v === '*') {
        left = left * right;
      } else {
        if (right === 0) throw new FormulaFailure(ERR.divZero);
        left = left / right;
      }
    }
  }

  private unary(): number {
    const tk = this.peek();
    if (tk?.t === 'op' && (tk.v === '+' || tk.v === '-')) {
      this.pos++;
      const v = this.unary();
      return tk.v === '-' ? -v : v;
    }
    return this.primary();
  }

  private primary(): number {
    const tk = this.peek();
    if (!tk) throw new FormulaFailure(ERR.incomplete);
    if (tk.t === 'num') { this.pos++; return tk.v; }
    if (tk.t === '(') {
      this.pos++;
      const v = this.expr();
      if (this.peek()?.t !== ')') throw new FormulaFailure(ERR.brackets);
      this.pos++;
      return v;
    }
    if (tk.t === ')') throw new FormulaFailure(ERR.brackets);
    throw new FormulaFailure(ERR.incomplete);
  }
}

class FormulaFailure extends Error {}

/** Round to the cent/paisa a money field can actually hold. */
export function roundAmount(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Strip the spreadsheet-style `=` that introduces a formula.
 *
 * `=10+5+3+2` is how anyone who has used Excel starts a calculation, and the
 * habit is strong enough that the leading key is pressed before any thought
 * about whether this field is a spreadsheet. Accepting it costs nothing and
 * removes a dead end.
 *
 * Deliberately stripped rather than added to `ALLOWED`: `=` is only meaningful
 * as a prefix, never as an operator. Widening the charset would let `1=2` reach
 * the tokenizer and fail with a confusing message instead of the honest
 * "Use only numbers and + − × ÷ ( )."
 */
function stripFormulaPrefix(body: string): string {
  return body.startsWith('=') ? body.slice(1).trim() : body;
}

/** True when the input contains arithmetic rather than a plain number. */
export function isFormula(input: string): boolean {
  const body = input.trim();
  if (!body) return false;
  // An explicit `=` says "this is a formula" even when what follows is a bare
  // number, so `=250` still previews and confirms the prefix was understood.
  if (body.startsWith('=')) return true;
  // A leading sign on an otherwise bare number is not "a formula" to the user.
  return /[+\-*/×÷()]/.test(normaliseSyntax(body).trim().replace(/^[+-]/, ''));
}

/**
 * What a result is for. An amount is rounded to the cent a money field can
 * hold. A rate is not money: 1/190 (one rupiah in rupees) is 0.005263, and
 * rounding it to two places would make it 0.01, almost twice the real rate.
 */
export type FormulaKind = 'amount' | 'rate';

/**
 * Evaluate an amount field. Returns the numeric value for `42`, `(100-25)/5`
 * and the spreadsheet form `=10+5+3+2` alike; returns a named error for
 * anything the grammar rejects. An empty string is an error (`This formula is
 * incomplete.`) so callers can treat "nothing typed" and "typed nonsense" with
 * the same branch if they wish.
 */
export function evaluateFormula(input: string, kind: FormulaKind = 'amount'): FormulaResult {
  const src = String(input ?? '');
  if (src.length > MAX_LENGTH) return { ok: false, error: ERR.tooLong };
  // `=` first, so a lone "=" reads as an unfinished formula rather than a
  // character-set violation.
  const typed = stripFormulaPrefix(src.trim());
  if (MARK_BETWEEN_NUMBERS.test(typed)) return { ok: false, error: ERR.number };
  const body = normaliseSyntax(typed).trim();
  if (!body) return { ok: false, error: ERR.incomplete };
  if (!ALLOWED.test(body)) return { ok: false, error: ERR.chars };

  const tokens = tokenize(body);
  if (!Array.isArray(tokens)) return tokens;
  if (tokens.length === 0) return { ok: false, error: ERR.incomplete };

  let value: number;
  try {
    value = new Parser(tokens).parse();
  } catch (e) {
    return { ok: false, error: e instanceof FormulaFailure ? e.message : ERR.incomplete };
  }
  if (!Number.isFinite(value)) return { ok: false, error: ERR.range };

  // A rate keeps its precision; 12 significant digits only drops float noise
  // such as 0.1 + 0.2 = 0.30000000000000004.
  const rounded = kind === 'rate' ? Number(value.toPrecision(12)) : roundAmount(value);
  // Beyond this the value stops being a believable amount and starts being a
  // float-precision artefact.
  if (Math.abs(rounded) > 1e12) return { ok: false, error: ERR.range };

  return { ok: true, value: rounded, isExpression: isFormula(body) };
}

/**
 * Convenience for callers that only need "a number or nothing" — the same
 * `Math.max(0, Number(x) || 0)` shape the tools already use, but formula-aware.
 *
 * Keeps clamping at zero, because its remaining callers are budget figures: a
 * negative budget, target or allocation is not a refund, it is a typo. Expense
 * amounts, which CAN legitimately be negative, use `formulaSignedAmount`.
 */
export function formulaAmount(input: string): number {
  const r = evaluateFormula(input);
  return r.ok ? Math.max(0, r.value) : 0;
}

/**
 * As `formulaAmount`, but preserves sign.
 *
 * A negative expense is how a refund, a reimbursement, a cashback credit or a
 * corrected double-entry is recorded: it belongs to the category it reverses,
 * so netting it there is what makes the category total tell the truth. Booking
 * it as income instead would leave the original spend overstating that category
 * forever.
 *
 * Split from `formulaAmount` rather than adding a flag so the two intents can
 * never be confused at a call site — budgets clamp, ledger entries sign.
 */
export function formulaSignedAmount(input: string): number {
  const r = evaluateFormula(input);
  return r.ok ? r.value : 0;
}

/** A bare decimal — the only shape a `type="number"` field reports besides ''. */
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/**
 * A text amount field reduced to the string a `type="number"` input would
 * have reported: a plain number exactly as typed, a formula as its result,
 * and '' for anything unfinished or unreadable.
 *
 * For tools that keep their fields as raw strings, validate them with
 * `Number()`, and save them for other modules to read back the same way. The
 * dashboard's own parser strips non-digits, so a saved `500000*2` would come
 * back as 5,000,002; resolving at the boundary keeps every downstream
 * `Number()` — and every validation message — exactly as it was. A plain
 * number skips the evaluator entirely, so it is neither rounded nor capped
 * here: the range checks that already exist keep doing that job.
 */
export function plainAmount(input: string): string {
  return plain(input, 'amount');
}

/** As `plainAmount`, for a rate: a sum keeps its precision (see FormulaKind). */
export function plainRate(input: string): string {
  return plain(input, 'rate');
}

// One argument each above, so `.map(plainAmount)` can never pass an index in.
function plain(input: string, kind: FormulaKind): string {
  const body = String(input ?? '').trim();
  if (PLAIN_NUMBER.test(body)) return body;
  const r = evaluateFormula(body, kind);
  return r.ok ? String(r.value) : '';
}
