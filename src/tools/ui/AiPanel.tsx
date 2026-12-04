import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useInRouterContext } from 'react-router';
import { useInertOutside } from '../../hooks/useInertOutside';
import { useAuth } from '../../context/AuthContext';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useCloseOnBack } from '../../hooks/useCloseOnBack';
import { useSheetDrag } from '../../hooks/useSheetDrag';
import { useExitMotion } from '../../hooks/useExitMotion';
import { useCurrency } from '../CurrencyContext';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { currentMonth } from '../lib/month';
import { getJSON } from '../lib/storage';
import { loadExpenses } from '../lib/expense';
import { loadCatViewFor } from '../lib/budgetCatsMonth';
import { allCategories, type BudgetStore } from '../lib/budget';
import { ask, askForMonthlyReview, type AskResult } from '../ai/assistant';
import { describeFocus, type AiFocus, type FocusDescription } from '../ai/focus';
import { budgetLinked } from '../lib/budgetLink';
import { sendUserReport, track } from '../../lib/analytics';
import { SUPPORT_MAILTO } from '../../shared/brand';
import { SUGGESTED_PROMPTS, MAX_QUESTION_CHARS } from '../ai/prompts';
import {
  loadHistory, saveHistory, clearHistory, pruneOtherUsers, newMessageId,
  type ChatMessage,
} from '../ai/history';
import type { AiChart, AiHighlight } from '../ai/validate';
import type { GroundingReport } from '../ai/grounding';
import { setupHelp, SETUP_QUESTIONS } from '../ai/setupHelp';
import { readPlanContext } from '../ai/planContext';
import { AI_RECIPIENT, hasAiConsent, setAiConsent } from '../../lib/ai/consent';
import { useOnDeviceAi, useOnDevicePreference } from '../../lib/ai/onDevice';
import { BRIEFING_QUESTION } from '../ai/briefing';
import { useVoiceConversation } from '../../lib/voice/useVoiceConversation';
import { speechTextFor } from '../../lib/voice/speechText';
import { MicIcon, VoiceBar } from './VoiceBar';
import { ActionCard, ActionStyles, NavBridge } from './ActionCard';
import { looksLikeAction } from '../ai/actions/prompt';
import { pickAction } from '../ai/actions/pick';
import { actionSummary } from '../ai/actions/summary';
import type { AssistantAction, Resolution } from '../ai/actions/plan';
import { learnCategoryWords } from '../lib/quickAdd';
import { loadTrips } from '../lib/trips';
import { loadMarket, marketFor } from '../lib/markets';
import { ymdLocal } from '../../lib/date';

/**
 * FinatriX AI — the conversation surface.
 *
 * Lazily imported: this module, the markdown renderer and the prompt/validation
 * layer are only fetched when someone actually opens the assistant, so the cost
 * of the feature is zero for everyone who does not use it.
 *
 * The data is read fresh on every question rather than captured at mount. The
 * panel stays open while the user logs a transaction behind it, and answering
 * from a stale snapshot would be confidently wrong — the one failure mode this
 * feature cannot afford.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

/** The review is a document, not a chat turn — it gets its own entry point. */
const REVIEW_PROMPT = 'Create a monthly review';

export interface AiPanelProps {
  id: string;
  onClose: () => void;
  /** Captured before the dialog makes the underlying page inert. */
  returnFocus?: HTMLElement | null;
  /** What the user was looking at when they opened it; null for the plain FAB. */
  focus?: AiFocus | null;
  /**
   * Bumped by the provider on every open. Pressing a second ✨ button while the
   * panel is already open changes `focus` but not the mount, so the panel needs
   * a signal that a *new* open happened in order to re-prime its subject line.
   */
  openedAt?: number;
  /** Bumped when Siri or Google's assistant asked for a voice conversation. */
  voiceAt?: number;
}

export default function AiPanel(props: AiPanelProps) {
  const { user } = useAuth();
  // Changing accounts remounts the composer and invalidates any pending reply.
  return <AccountAiPanel key={user?.id ?? 'signed-out'} {...props} />;
}

function AccountAiPanel({ id, onClose, returnFocus = null, focus = null, openedAt = 0, voiceAt = 0 }: AiPanelProps) {
  const { user, configured } = useAuth();
  const { code, cfmt } = useCurrency();
  // The panel is also rendered outside a router (in tests); only inside one
  // does it get the router's navigate for "open my budget".
  const inRouter = useInRouterContext();
  const navRef = useRef<((href: string) => void) | null>(null);
  const uid = user?.id ?? '';

  // The subject the panel is pointed at. Tracked as state keyed on `openedAt`
  // so a fresh open re-primes it, while asking a question inside the panel does
  // not silently change what the header says the conversation is about.
  const [primedAt, setPrimedAt] = useState(-1);
  const [subject, setSubject] = useState<FocusDescription | null>(null);
  // Whether the subject's starting questions are still waiting to be offered.
  // An empty transcript shows them in the empty state; a returning user with
  // history would otherwise get a subject line and no questions, and be left to
  // type out "compare Groceries to previous months" by hand — which is the one
  // thing opening from a figure is supposed to save them from.
  const [primerOpen, setPrimerOpen] = useState(false);
  if (primedAt !== openedAt) {
    setPrimedAt(openedAt);
    const next = focus ? describeFocus(focus, budgetLinked()) : null;
    setSubject(next);
    setPrimerOpen(next !== null);
  }

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Which account `messages` was loaded for. Reconciled during render rather
  // than in an effect: an effect would paint one frame of the previous user's
  // conversation before replacing it, and that frame is somebody else's data.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (loadedFor !== uid) {
    setLoadedFor(uid);
    setMessages(uid ? loadHistory(uid) : []);
  }

  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  // A question held back until the user says whether it may go to a
  // third-party AI (lib/ai/consent). Nothing has been sent while this is set.
  // `voice` holds no question: it is the mic, asking before it starts.
  const [consentFor, setConsentFor] = useState<{ text: string; kind: 'chat' | 'review' | 'voice' } | null>(null);
  // Only to describe it honestly in the consent card: the phone's own model is
  // tried inside the transport, after the same permission.
  const onDevice = useOnDeviceAi();
  const [onDeviceOn] = useOnDevicePreference();
  const answersOnPhone = onDeviceOn && onDevice != null && onDevice.state !== 'unsupported';
  const allowRef = useRef<HTMLButtonElement>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLElement>(null);
  // Below 768px the panel is a bottom sheet: pull its header down to close.
  useSheetDrag(cardRef, headRef, onClose, '(max-width: 767px)');
  useExitMotion(cardRef, '.fx-ai-backdrop');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const active = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useBodyScrollLock(true);
  // Back closes the panel rather than changing the page behind it (M42).
  useCloseOnBack(onClose);

  // Drop every other account's transcript from this device. A storage write, so
  // it belongs in an effect; the load itself happens during render above.
  useEffect(() => {
    if (uid) pruneOtherUsers(uid);
  }, [uid]);

  // Focus the composer on open; hand focus back to the trigger on close.
  // A signed-out visitor has a disabled composer, which cannot take focus — so
  // focus falls to the dialog itself rather than being left on <body>, where a
  // screen reader would never enter the dialog at all.
  useEffect(() => {
    lastFocused.current = returnFocus ?? document.activeElement as HTMLElement | null;
    const t = setTimeout(() => {
      // Something inside the dialog already has focus — the consent card's
      // "Allow and send", say — so this deferred default must not take it back.
      const current = document.activeElement;
      if (current && current !== cardRef.current && cardRef.current?.contains(current)) return;
      const input = inputRef.current;
      if (input && !input.disabled) input.focus();
      else cardRef.current?.focus();
    }, 40);
    return () => {
      clearTimeout(t);
      lastFocused.current?.focus?.({ preventScroll: true }); // the page stays where it was
    };
  }, [returnFocus]);

  // The page behind is out of reach for swipe-driven screen readers too.
  useInertOutside(cardRef);

  // Whether the full-screen voice mode is open, and the mic that opened it.
  const voiceOn = useRef(false);
  const micRef = useRef<HTMLButtonElement>(null);

  // Escape closes; Tab is trapped inside the dialog.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        // The full-screen voice mode takes Escape itself: it ends the conversation, not the chat.
        if (voiceOn.current) return;
        if (confirmClear) { setConfirmClear(false); return; }
        onClose();
        return;
      }
      if (ev.key !== 'Tab') return;
      // The voice screen keeps Tab to its own controls.
      if (voiceOn.current) return;
      const nodes = cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!nodes || nodes.length === 0) return;
      const list = Array.from(nodes).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement as HTMLElement;
      if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, confirmClear]);

  // Keep the newest turn in view as the conversation grows. `primerOpen` counts:
  // priming an existing conversation appends the new subject's questions, and
  // they are worthless sitting below the fold.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, primerOpen]);

  // The transcript as last written. A voice conversation asks its next question
  // straight after the previous answer, before React has re-rendered `send`
  // with the new transcript; reading this instead of the render's `messages`
  // means that question can never be appended to a stale copy and erase the
  // turn before it.
  const messagesRef = useRef<ChatMessage[]>([]);
  useLayoutEffect(() => { messagesRef.current = messages; }, [messages]);

  const persist = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next;
    setMessages(next);
    if (uid) saveHistory(uid, next);
  }, [uid]);

  /** Everything the snapshot needs, read at the moment the question is asked. */
  const focusMonth = focus?.month;
  const readData = useCallback(() => {
    const month = focusMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(focusMonth) ? focusMonth : currentMonth();
    return {
      items: loadExpenses(),
      cats: loadCatViewFor(month).active,
      budgetStore: getJSON<BudgetStore>('fx_bb_data', {}),
      month,
      currency: code,
      now: new Date(),
      // Each plan is computed by its own tool and read fresh for this question.
      plan: readPlanContext(code),
    };
  }, [code, focusMonth]);

  /**
   * A card for a message that asks for an action, or null to answer it in the
   * chat instead. The model picks the action and copies the user's words; the
   * app reads the numbers and does the maths (ai/actions/plan.ts).
   */
  const prepareAction = useCallback(async (text: string): Promise<ChatMessage[] | null> => {
    const data = readData();
    const categories = allCategories(data.cats).map((c) => ({ k: c.k, l: c.l }));
    const trips = loadTrips();
    let resolution: Resolution;
    try {
      resolution = await pickAction({
        utterance: text, now: data.now, homeCurrency: code, month: data.month, categories,
        learned: learnCategoryWords(data.items, new Set(categories.map((c) => c.k))),
        trips, budgets: data.budgetStore, market: marketFor(loadMarket()),
      });
    } catch {
      return null;
    }
    if (resolution.kind === 'none') return null;
    const base = { id: newMessageId(), role: 'assistant' as const, at: new Date().toISOString(), model: 'FinatriX actions' };
    if (resolution.kind === 'refuse') {
      return [{ ...base, text: resolution.message, ...(resolution.href ? { link: { href: resolution.href, label: resolution.hrefLabel ?? 'Open' } } : {}) }];
    }
    const categoryLabel = (key: string, month: string) => allCategories(loadCatViewFor(month).active).find((c) => c.k === key)?.l ?? key;
    const summaryCtx = { money: cfmt, categoryLabel, trips, today: ymdLocal(data.now) };
    if (resolution.kind === 'plan') {
      // Several writes: one card each, saved one tap at a time (step 3.9).
      const n = resolution.actions.length;
      const cards = resolution.actions.map((action, i): ChatMessage => ({
        ...base, id: newMessageId(), text: `${n > 1 ? `${i + 1} of ${n}. ` : ''}${actionSummary(action, summaryCtx)}`, action,
      }));
      const skipped = resolution.skipped.map((t): ChatMessage => ({ ...base, id: newMessageId(), text: t }));
      return [...cards, ...skipped];
    }
    return [{ ...base, text: actionSummary(resolution.action, summaryCtx), action: resolution.action }];
  }, [readData, code, cfmt]);

  /** Go to a screen the assistant opened or linked to. The panel closes, so the screen is visible. */
  const openHref = useCallback((href: string) => {
    if (navRef.current) navRef.current(href);
    else window.location.assign(href);
    onClose();
  }, [onClose]);

  /** A card's new state (saved, undone, a category changed), written into its turn. */
  const updateAction = useCallback((messageId: string, next: AssistantAction) => {
    persist(messagesRef.current.map((m) => (m.id === messageId ? { ...m, action: next } : m)));
  }, [persist]);

  /** Resolves with the reply it added, or null when nothing was asked. */
  const send = useCallback(async (question: string, kind: 'chat' | 'review' = 'chat'): Promise<ChatMessage | null> => {
    const text = question.trim();
    if (!text || busy || pending.current) return null;
    // Explicit permission before the first question leaves for a third-party
    // AI (App Review 5.1.2(i)). Setup help is answered on the device and a
    // guest's question never leaves it, so neither needs asking.
    if (uid && !hasAiConsent(uid) && !(kind === 'chat' && setupHelp(text))) {
      setConsentFor({ text, kind });
      return null;
    }
    pending.current = true;

    const asked: ChatMessage = {
      id: newMessageId(), role: 'user', text, at: new Date().toISOString(),
    };
    const withQuestion = [...messagesRef.current, asked];
    persist(withQuestion);
    setDraft('');
    setBusy(true);
    // The questions have served their purpose; leaving them under the answer
    // would offer the user the same four prompts they just picked from.
    setPrimerOpen(false);

    // Only successful turns become context — replaying an error message would
    // teach the model that failures are part of the conversation.
    const history = withQuestion
      .filter((m) => !m.failed)
      .slice(-7, -1)
      .map((m) => ({ role: m.role, text: m.text }));

    const help = kind === 'chat' ? setupHelp(text) : null;
    if (help || !uid) {
      const guide: ChatMessage = { id: newMessageId(), role: 'assistant', text: help || 'I can help you find your way around FinatriX without an account. Try one of the setup questions above. Sign in for AI answers about your finances.', at: new Date().toISOString(), model: 'FinatriX setup guide' };
      persist([...withQuestion, guide]);
      pending.current = false;
      setBusy(false);
      inputRef.current?.focus();
      return guide;
    }
    // "Add 450 for lunch", "open my budget": a card instead of an answer. Only
    // messages that could be an action are asked about, and anything the
    // picker cannot act on (or a picker that is unavailable) goes on to the
    // chat below exactly as before.
    if (kind === 'chat' && looksLikeAction(text)) {
      const acted = await prepareAction(text);
      if (!active.current) return null;
      if (acted && acted.length) {
        pending.current = false;
        persist([...withQuestion, ...acted]);
        setBusy(false);
        track('ai_message_sent', { kind, where: focus?.kind ?? 'none', ok: true });
        const [first] = acted;
        if (acted.length === 1 && first.action?.kind === 'open') openHref(first.action.href);
        else inputRef.current?.focus();
        // Voice reads every card of a plan, in order; the transcript keeps them apart.
        return acted.length === 1 ? first : { ...first, text: acted.map((m) => m.text).join(' ') };
      }
    }

    let result: AskResult;
    try {
      const data = readData();
      result = kind === 'review'
        ? await askForMonthlyReview(data)
        : await ask({ ...data, question: text, history, focus });
    } catch {
      result = {
        ok: false,
        retryable: true,
        message: 'Something went wrong reaching FinatriX AI. Please try again.',
      };
    }

    // A response may arrive after closing, clearing the session or switching
    // accounts. It must not recreate a transcript that was deliberately removed.
    if (!active.current) return null;
    pending.current = false;

    const reply: ChatMessage = result.ok
      ? {
          id: newMessageId(), role: 'assistant', text: result.answer,
          at: new Date().toISOString(), model: result.model, origin: result.origin,
          chart: result.chart, followUps: result.followUps,
          ...(result.headline ? { headline: result.headline } : {}),
          ...(result.highlights.length ? { highlights: result.highlights } : {}),
          // Stored with the turn, not recomputed on render: it describes the
          // evidence as it stood when the answer was given, and a transaction
          // logged afterwards must not silently upgrade an old answer's badge.
          // Omitted rather than stored null when the answer did not read their
          // data, so a stored turn has one way of saying "no badge here".
          ...(result.confidence ? { confidence: result.confidence } : {}),
          ...(result.grounding ? { grounding: result.grounding } : {}),
          ...(subject ? { focusTitle: subject.title } : {}),
        }
      : {
          id: newMessageId(), role: 'assistant', text: result.message,
          at: new Date().toISOString(), failed: true,
        };

    // One event per completed turn, carrying only the SHAPE of the exchange:
    // whether it was a chat question or a monthly review, what subject the
    // panel was focused on, and whether the model answered.
    //
    // `where` is `AiFocus['kind']` — 'budget', 'category', 'transaction' and so
    // on — which is an enum this codebase defines, never anything the user
    // typed. The focus object also carries labels and ids (a category name, a
    // transaction id); those are deliberately not read here, and would be
    // dropped by the prop allowlist even if they were.
    track('ai_message_sent', { kind, where: focus?.kind ?? 'none', ok: result.ok });

    persist([...withQuestion, reply]);
    setBusy(false);
    inputRef.current?.focus();
    return reply;
  }, [busy, persist, readData, focus, subject, uid, prepareAction, openHref]);

  // Voice: the same `send`, with the reply turned into speech. Every figure
  // read aloud is one on screen, formatted the way the screen shows it.
  const voice = useVoiceConversation(async (question) => {
    const reply = await send(question);
    if (!reply) return null;
    const tiles = (reply.highlights ?? []).map((h) => `${h.label}: ${formatValue(h.value, h.unit, cfmt)}`);
    return {
      spoken: speechTextFor({ headline: reply.headline, tiles, text: reply.text }),
      failed: reply.failed === true,
    };
  });
  useLayoutEffect(() => { voiceOn.current = voice.active; });
  // Voice is offered to signed-in users only: a guest gets setup help, which
  // is quicker to tap than to say, and the consent below is about AI answers.
  const canTalk = voice.canListen && !!uid && configured;

  const startVoice = () => {
    if (voice.active) {
      voice.stop('user');
      return;
    }
    // The existing AI consent covers voice, and is asked before the mic opens.
    if (!hasAiConsent(uid)) {
      setConsentFor({ text: '', kind: 'voice' });
      return;
    }
    voice.start();
  };

  useEffect(() => {
    if (consentFor) allowRef.current?.focus();
  }, [consentFor]);

  // Siri / Google's assistant: start talking as if the mic had been tapped,
  // consent card first when it has not been given. Once per request. Where
  // the phone cannot listen, the panel stays open for typing.
  const startVoiceRef = useRef(startVoice);
  useLayoutEffect(() => { startVoiceRef.current = startVoice; });
  const voiceHandled = useRef(0);
  useEffect(() => {
    if (!voiceAt || voiceHandled.current === voiceAt || !canTalk) return;
    voiceHandled.current = voiceAt;
    if (!voice.active) startVoiceRef.current();
  }, [voiceAt, canTalk, voice.active]);

  const allowAi = () => {
    const held = consentFor;
    setAiConsent(uid, true);
    setConsentFor(null);
    if (held?.kind === 'voice') voice.start();
    else if (held) void send(held.text, held.kind);
  };

  const declineAi = () => {
    // The question goes back in the box, unsent, so declining loses nothing.
    if (consentFor?.kind === 'chat') setDraft(consentFor.text);
    setConsentFor(null);
    inputRef.current?.focus();
  };

  const doClear = () => {
    if (uid) clearHistory(uid);
    setMessages([]);
    setConfirmClear(false);
    inputRef.current?.focus();
  };

  const signedOut = !uid;
  const canSend = !busy && draft.trim().length > 0;

  const body = (
    <div className="fx-tools fx-scope fx-ai-shell">
      <style>{PANEL_STYLES}</style>
      <ActionStyles />
      {inRouter && <NavBridge navigateRef={navRef} />}
      <div className="fx-ai-backdrop" onClick={onClose} aria-hidden="true" />

      <div
        className="fx-ai-card"
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        id={id}
        tabIndex={-1}
      >
        <header className="fx-ai-head" ref={headRef}>
          <div className="fx-ai-title">
            {/* The same mark the launcher and every ✨ trigger use — the panel
                is the thing they open, so a different glyph here read as a
                different feature. */}
            <span className="fx-ai-mark" aria-hidden="true">
              <Icon name="sparkle" size={15} />
            </span>
            {/* When the panel was opened from a figure, the subject line names
                that figure — the user should never have to re-describe what
                they were just looking at. */}
            <div>
              <h2 id={titleId}>{subject ? subject.title : 'FinatriX AI'}</h2>
              <p>{subject ? subject.subtitle : 'Answers from your own budget and spending'}</p>
            </div>
          </div>
          <div className="fx-ai-headbtns">
            {messages.length > 0 && !confirmClear && (
              <button type="button" className="fx-ai-ghost" onClick={() => setConfirmClear(true)}>
                Clear
              </button>
            )}
            {confirmClear && (
              <>
                <button type="button" className="fx-ai-ghost danger" onClick={doClear}>
                  Delete history
                </button>
                <button type="button" className="fx-ai-ghost" onClick={() => setConfirmClear(false)}>
                  Keep
                </button>
              </>
            )}
            <button type="button" className="fx-ai-ghost" onClick={onClose} aria-label="Close FinatriX AI">
              {/* Inline rather than from the sprite: the icon set has no close
                  glyph, and adding one to a shared sprite for a single caller
                  costs every page that renders it. */}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>

        <div className="fx-ai-log" ref={listRef} role="log" aria-live="polite" aria-label="Conversation">
          <details open={signedOut || undefined} className="fx-ai-empty">
            {/* "No account needed" is the point of this block for a visitor who
                has not signed in. To somebody already signed in it reads as a
                stray instruction, so they are told what it holds instead. */}
            <summary>{signedOut ? 'Setup help · no account needed' : 'Setup help · how FinatriX works'}</summary>
            <p className="note">These are written product instructions, answered on your device.</p>
            <div className="fx-ai-chips">{SETUP_QUESTIONS.map(q => <button type="button" className="fx-ai-chip" disabled={busy} key={q} onClick={() => void send(q)}>{q}</button>)}</div>
            <p className="note" style={{ marginTop: 12 }}><a href="/welcome">Set up your month</a> · <a href="/tools/dashboard">Dashboard</a> · <a href="/tools/expenses">Expenses</a> · <a href="/tools/goals">Goals</a> · <a href="/tools/settings">Settings</a></p>
          </details>
          {messages.length === 0 && (
            <EmptyState
              signedOut={signedOut}
              configured={configured}
              subject={subject}
              onPick={(q) => void send(q)}
              onReview={() => void send(REVIEW_PROMPT, 'review')}
            />
          )}

          {messages.map((m) => (
            <Turn
              key={m.id} message={m} onFollowUp={(q) => void send(q)} busy={busy}
              onAction={(next) => updateAction(m.id, next)} onOpen={openHref}
            />
          ))}

          {/* An existing conversation, newly pointed at something. The empty
              state already offers these when there is no transcript, so this
              covers the other case rather than duplicating it. */}
          {primerOpen && subject && messages.length > 0 && !busy && (
            <div className="fx-ai-primer">
              <p className="fx-ai-primer-head">
                <Icon name="sparkle" size={13} aria-hidden="true" />
                About {subject.title}
              </p>
              <div className="fx-ai-chips">
                {subject.prompts.map((p) => (
                  <button key={p} type="button" className="fx-ai-chip" onClick={() => void send(p)}>
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {busy && (
            <div className="fx-ai-turn assistant">
              <div className="fx-ai-bubble" role="status">
                <span className="fx-ai-dots" aria-hidden="true"><i /><i /><i /></span>
                Reading your figures…
              </div>
            </div>
          )}
        </div>

        {consentFor && (
          <div className="fx-ai-consent" role="group" aria-labelledby={`${id}-consent`}>
            <p id={`${id}-consent`} className="fx-ai-consent-head">
              {consentFor.kind === 'voice' ? 'Talk to FinatriX AI?' : 'Send this to an AI provider?'}
            </p>
            {consentFor.kind === 'voice' && (
              <p className="fx-ai-consent-body">
                Your phone or browser’s speech service turns what you say into text, and reads the answers aloud.
                FinatriX never receives the audio.
              </p>
            )}
            <p className="fx-ai-consent-body">
              To answer, FinatriX sends your question{consentFor.kind !== 'review' ? ', the recent conversation' : ''} and
              the figures from your tools that it needs to {AI_RECIPIENT}. Your name, email address and account ID are
              not sent. Answers are educational, not financial advice.
            </p>
            {answersOnPhone && (
              <p className="fx-ai-consent-body">
                Where it can, the AI built into this phone answers instead, and then nothing leaves the phone.
              </p>
            )}
            <div className="fx-ai-consent-actions">
              <button ref={allowRef} type="button" className="fx-ai-review" onClick={allowAi}>
                {consentFor.kind === 'voice' ? 'Allow and start talking' : 'Allow and send'}
              </button>
              <button type="button" className="fx-ai-ghost" onClick={declineAi}>Not now</button>
            </div>
            <p className="fx-ai-consent-note">You can withdraw this at any time in Settings → Privacy.</p>
          </div>
        )}

        {canTalk && <VoiceBar voice={voice} id={id} returnFocus={micRef} />}

        <form
          className="fx-ai-composer"
          onSubmit={(e) => { e.preventDefault(); void send(draft); }}
        >
          <label className="fx-sr-only" htmlFor={`${id}-input`}>Ask FinatriX AI about your money</label>
          <textarea
            id={`${id}-input`}
            ref={inputRef}
            rows={1}
            maxLength={MAX_QUESTION_CHARS}
            placeholder={signedOut ? 'Ask how to use FinatriX…' : 'Ask about your money, or how money works…'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter is a newline — the convention every
              // chat surface uses, so nobody has to learn it here.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          {canTalk && (
            <button
              ref={micRef}
              type="button"
              className={`fx-ai-mic${voice.active ? ' is-on' : ''}`}
              onClick={startVoice}
              disabled={busy && !voice.active}
              aria-pressed={voice.active}
              aria-label="Talk hands-free"
              title={voice.active ? 'Stop talking' : 'Talk hands-free'}
            >
              <MicIcon />
            </button>
          )}
          <button type="submit" className="fx-ai-send" disabled={!canSend} aria-label="Send question">
            <Icon name="arrow-up" size={17} />
          </button>
        </form>

        {/* A privacy statement, not a scope statement — the assistant answers
            general money questions too, so this says whose records it can read
            rather than what it is allowed to talk about. */}
        <p className="fx-ai-foot">
          Setup help and instant briefings stay on your device. AI answers send your question and the relevant figures to OpenRouter and a third-party AI model, only after you allow it. Educational only. <a href="/tools/settings">Privacy controls</a>
        </p>
      </div>
    </div>
  );

  // Portaled to <body>: a fixed overlay must never sit under an ancestor that
  // animates transform, which would become its containing block.
  return createPortal(body, document.body);
}

/* ── Pieces ── */

function EmptyState({ signedOut, configured, subject, onPick, onReview }: {
  signedOut: boolean;
  configured: boolean;
  /** Set when the panel was opened from a figure rather than from the FAB. */
  subject: FocusDescription | null;
  onPick: (q: string) => void;
  onReview: () => void;
}) {
  if (signedOut) {
    return (
      <div className="fx-ai-empty">
        <p className="fx-ai-lead">Sign in for AI answers about your finances.</p>
        <p className="note">
          {configured
            ? 'Setup help above is available now. For questions about your own figures, sign in to use the AI service.'
            : 'This build has no backend configured, so the assistant is unavailable here.'}
        </p>
        {configured && <a href="/login?next=%2Ftools%2Fdashboard">Sign in</a>}
      </div>
    );
  }
  // Opened from a figure: offer the questions worth asking about *that*, so the
  // user never has to work out how to phrase a question about a heatmap. The
  // generic prompts and the review would only bury them.
  const prompts = subject ? subject.prompts : SUGGESTED_PROMPTS;

  return (
    <div className="fx-ai-empty">
      <p className="fx-ai-lead">{subject ? 'What would you like to know?' : 'Ask anything about your money.'}</p>
      {/* Both halves of the feature, in the order they matter. The grounding
          promise comes first because it is what makes the figures trustworthy;
          the second sentence exists because otherwise nobody discovers they can
          ask how an index fund works, and simply never asks. */}
      <p className="note">
        Every figure comes from what you have logged — if something is not in your data,
        FinatriX AI will say so rather than guess. It can also explain how money works,
        from compounding to tax regimes.
      </p>
      {!subject && (
        <button type="button" className="fx-ai-review" onClick={() => onPick(BRIEFING_QUESTION)}>
          <Icon name="sparkle" size={15} aria-hidden="true" />
          Get my instant financial briefing
        </button>
      )}
      {!subject && (
        <button type="button" className="fx-ai-review" onClick={onReview}>
          <Icon name="pie" size={15} aria-hidden="true" />
          Create a monthly review
        </button>
      )}
      <div className="fx-ai-chips">
        {prompts.map((p) => (
          <button key={p} type="button" className="fx-ai-chip" onClick={() => onPick(p)}>
            {p}
          </button>
        ))}
      </div>
    </div>
  );
}

function Turn({ message, onFollowUp, busy, onAction, onOpen }: {
  message: ChatMessage;
  onFollowUp: (q: string) => void;
  busy: boolean;
  onAction: (next: AssistantAction) => void;
  onOpen: (href: string) => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="fx-ai-turn user">
        <div className="fx-ai-bubble">{message.text}</div>
      </div>
    );
  }
  return (
    <div className="fx-ai-turn assistant">
      <div className={`fx-ai-bubble${message.failed ? ' is-bad' : ''}`}>
        {/* The shape of an answer: the answer in a sentence, its figures as
            tiles, the support as bullets, and a picture when one is faster
            than words. Older turns have only the markdown and render as they
            always did. */}
        {!message.failed && message.headline && <p className="fx-ai-headline">{message.headline}</p>}
        {!message.failed && !!message.highlights?.length && <Highlights items={message.highlights} />}
        {message.failed ? <p>{message.text}</p> : <AnswerBody text={message.text} />}
        {message.chart && <AiChartView chart={message.chart} />}
        {/* How much data the answer stood on. Measured from the snapshot before
            the model was called — never the model's own opinion of itself. The
            basis is spelled out because "Low confidence" without a reason is
            just a hedge. */}
        {message.origin === 'local' && <p className="fx-ai-conf">Calculated on your device · no AI request</p>}
        {message.origin === 'device' && <p className="fx-ai-conf">Answered on this phone by {message.model} · nothing was sent</p>}
        {message.confidence && (
          <p className={`fx-ai-conf is-${message.confidence.level}`}>
            <span>{message.confidence.label}</span> · {message.confidence.basis}
          </p>
        )}
        {/* Which amounts trace to the user's records — checked after the model
            answered, against the data it was given. Amounts that do not are
            named, not removed: they are often suggested targets, and the user
            should be able to tell those from their own figures at a glance. */}
        {message.grounding && <GroundingNote report={message.grounding} />}
      </div>
      {message.action && <ActionCard action={message.action} onChange={onAction} onOpen={onOpen} />}
      {message.link && (
        <a className="fx-act-link" href={message.link.href} onClick={(e) => { e.preventDefault(); onOpen(message.link!.href); }}>
          {message.link.label}
        </a>
      )}
      {!message.failed && message.origin !== 'local' && !message.action && !message.link && <ReportAnswer text={message.text} />}
      {!!message.followUps?.length && (
        <div className="fx-ai-chips">
          {message.followUps.map((f) => (
            <button key={f} type="button" className="fx-ai-chip" disabled={busy} onClick={() => onFollowUp(f)}>
              {f}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const REPORT_REASONS = [
  { kind: 'harmful', label: 'Offensive or harmful' },
  { kind: 'wrong', label: 'Wrong or misleading' },
  { kind: 'other', label: 'Something else' },
] as const;

/**
 * Flag an AI answer.
 *
 * Google Play requires apps with generative AI to let people report offensive
 * output from inside the app, and the product needs the signal regardless: a
 * reported answer is the clearest evidence the grounding rules missed
 * something. The report itself is a reason code only — the answer text never
 * leaves the device this way. It is delivered even when usage analytics is
 * switched off (see `sendUserReport`), and "reported" is only said once the
 * server has it. Sending the text is the user's own choice, through an email
 * they can read and edit before it goes anywhere.
 */
export function ReportAnswer({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'choosing' | 'sending' | 'sent' | 'failed'>('idle');
  const reportRef = useRef<HTMLButtonElement>(null);
  const firstReasonRef = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const returning = useRef(false);

  // Each step replaces the control that had focus, so move focus with it —
  // otherwise it falls to <body> and a keyboard or TalkBack user is lost.
  useEffect(() => {
    if (state === 'choosing') firstReasonRef.current?.focus();
    else if (state === 'sent' || state === 'failed') outcomeRef.current?.focus();
    else if (state === 'idle' && returning.current) reportRef.current?.focus();
    returning.current = false;
  }, [state]);

  async function report(kind: (typeof REPORT_REASONS)[number]['kind']) {
    setState('sending');
    setState((await sendUserReport('ai_answer_reported', { kind })) ? 'sent' : 'failed');
  }

  if (state === 'idle') {
    return (
      <button ref={reportRef} type="button" className="fx-ai-report" onClick={() => setState('choosing')} aria-label="Report this answer">
        Report
      </button>
    );
  }
  if (state === 'choosing' || state === 'sending') {
    const sending = state === 'sending';
    return (
      <div className="fx-ai-chips" role="group" aria-label="Why are you reporting this answer?" aria-busy={sending}>
        {REPORT_REASONS.map((r, i) => (
          <button
            key={r.kind}
            ref={i === 0 ? firstReasonRef : undefined}
            type="button"
            className="fx-ai-chip"
            disabled={sending}
            onClick={() => void report(r.kind)}
          >
            {r.label}
          </button>
        ))}
        <button
          type="button"
          className="fx-ai-chip"
          disabled={sending}
          onClick={() => {
            returning.current = true;
            setState('idle');
          }}
        >
          Cancel
        </button>
      </div>
    );
  }
  const body = encodeURIComponent(`Reported FinatriX AI answer:\n\n${text.slice(0, 1500)}\n\nWhat was wrong:\n`);
  const mailto = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Reported AI answer')}&body=${body}`;
  return state === 'sent' ? (
    <p ref={outcomeRef} tabIndex={-1} className="fx-ai-reported" role="status">
      Thanks — reported.{' '}
      <a href={mailto}>Add details by email</a>
    </p>
  ) : (
    <p ref={outcomeRef} tabIndex={-1} className="fx-ai-reported" role="alert">
      The report could not be sent — check your connection.{' '}
      <a href={mailto}>Report it by email instead</a>
    </p>
  );
}

function GroundingNote({ report }: { report: GroundingReport }) {
  const traced = report.checked - report.unmatched.length;
  const list = report.unmatched.length <= 3
    ? report.unmatched.join(', ')
    : `${report.unmatched.slice(0, 3).join(', ')} and ${report.unmatched.length - 3} more`;
  return (
    <p className={`fx-ai-ground${report.unmatched.length ? ' is-partial' : ''}`}>
      {report.checked > 0 && (report.unmatched.length === 0
        ? <>
            <Icon name="check" size={12} aria-hidden="true" />
            {' '}{report.checked === 1 ? 'The figure here traces' : `All ${report.checked} figures trace`} to your records
            {report.workedOut > 0 ? `, ${report.workedOut} worked out from them with the working shown.` : '.'}
          </>
        : <>
            {traced} of {report.checked} figures trace to your records. Not in them: {list}.
            {' '}Treat {report.unmatched.length === 1 ? 'it' : 'those'} as a suggestion or estimate, not your data.
          </>)}
      {report.chartWithheld && <> A chart was left out because its values could not be verified against their cited records.</>}
      {!!report.tilesWithheld && (report.chartWithheld
        ? <> {report.tilesWithheld === 1 ? 'A figure tile was' : `${report.tilesWithheld} figure tiles were`} left out for the same reason.</>
        : <> {report.tilesWithheld === 1 ? 'A figure tile was' : `${report.tilesWithheld} figure tiles were`} left out because {report.tilesWithheld === 1 ? 'its value was' : 'their values were'} not verified against their cited records.</>)}
    </p>
  );
}

/** An answer longer than this opens collapsed: the headline and tiles carry it. */
const LONG_ANSWER_CHARS = 900;

/**
 * The supporting markdown, collapsed when it runs long.
 *
 * The prompt asks for short answers and usually gets them; this is the safety
 * net for when it does not. Everything stays in the DOM — a screen reader still
 * reads the whole answer — and the button says what it does.
 */
function AnswerBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const long = text.length > LONG_ANSWER_CHARS;
  return (
    <>
      <div id={bodyId} className={`fx-ai-body${long && !open ? ' is-clamped' : ''}`}>
        <Markdown text={text} />
      </div>
      {long && (
        <button
          type="button"
          className="fx-ai-more"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Show less' : 'Show the full answer'}
        </button>
      )}
    </>
  );
}

function formatValue(value: number, unit: AiHighlight['unit'], cfmt: (n: number) => string): string {
  if (unit === 'currency') return cfmt(value);
  if (unit === 'percent') return `${Math.round(value * 10) / 10}%`;
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Key figures as tiles, read at a glance. Values were checked against the data. */
function Highlights({ items }: { items: AiHighlight[] }) {
  const { cfmt } = useCurrency();
  return (
    <dl className="fx-ai-tiles">
      {items.map((h) => (
        <div key={h.label} className={`fx-ai-tile is-${h.tone}`}>
          <dt>{h.label}</dt>
          <dd>{formatValue(h.value, h.unit, cfmt)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Theme tokens, in the order segments and series take them. */
const SERIES = ['var(--gold)', 'var(--blue)', 'var(--green)', 'var(--orange)', 'var(--purple)', 'var(--teal)'];

/**
 * The optional chart — bars, a trend line or a donut — drawn as DOM and inline
 * SVG rather than on a canvas.
 *
 * A handful of values does not need a charting library, and markup is readable
 * by a screen reader, selectable and printable, none of which a `<canvas>` is.
 * It also keeps Chart.js out of the lazy AI chunk. An illustration in a general
 * answer says so on the chart itself, and is never drawn in a currency.
 */
function AiChartView({ chart }: { chart: AiChart }) {
  const { cfmt } = useCurrency();
  const fmt = (v: number) => formatValue(v, chart.unit, cfmt);
  const type = chart.type ?? 'bar';
  return (
    <figure className={`fx-ai-chart${chart.illustrative ? ' is-illustrative' : ''}`}>
      {(chart.title || chart.illustrative) && (
        <figcaption>
          {chart.title}
          {chart.illustrative && <span className="fx-ai-illus">Illustration — not your data</span>}
        </figcaption>
      )}
      {type === 'line' ? <LineChart chart={chart} fmt={fmt} />
        : type === 'donut' ? <DonutChart chart={chart} fmt={fmt} />
          : <BarChart chart={chart} fmt={fmt} />}
    </figure>
  );
}

function BarChart({ chart, fmt }: { chart: AiChart; fmt: (v: number) => string }) {
  const max = Math.max(...chart.points.map((p) => p.value), 1);
  return (
    <dl>
      {chart.points.map((p) => (
        <div key={p.label} className="fx-ai-chart-row">
          <dt>{p.label}</dt>
          <dd>
            <span className="fx-ai-chart-bar" aria-hidden="true">
              <span style={{ width: `${(p.value / max) * 100}%` }} />
            </span>
            <span className="fx-ai-chart-v">{fmt(p.value)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function LineChart({ chart, fmt }: { chart: AiChart; fmt: (v: number) => string }) {
  const W = 320;
  const H = 120;
  const pad = { l: 6, r: 6, t: 16, b: 20 };
  const max = Math.max(...chart.points.map((p) => p.value), 1);
  const n = chart.points.length;
  const x = (i: number) => pad.l + (n === 1 ? 0 : (i * (W - pad.l - pad.r)) / (n - 1));
  // A zero baseline: a trend line that starts at its own minimum turns a 3%
  // wobble into a cliff.
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const path = chart.points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const last = chart.points[n - 1];
  const summary = chart.points.map((p) => `${p.label} ${fmt(p.value)}`).join(', ');
  return (
    <svg className="fx-ai-line" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Line chart: ${summary}`}>
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="fx-ai-axis" />
      <polyline points={`${x(0)},${H - pad.b} ${path} ${x(n - 1)},${H - pad.b}`} className="fx-ai-area" />
      <polyline points={path} className="fx-ai-stroke" />
      {chart.points.map((p, i) => (
        <circle key={p.label} cx={x(i)} cy={y(p.value)} r={i === n - 1 ? 3.5 : 2.2} className="fx-ai-dot" />
      ))}
      <text x={x(n - 1)} y={y(last.value) - 7} textAnchor="end" className="fx-ai-lab strong">{fmt(last.value)}</text>
      <text x={x(0)} y={H - 5} textAnchor="start" className="fx-ai-lab">{chart.points[0].label}</text>
      <text x={x(n - 1)} y={H - 5} textAnchor="end" className="fx-ai-lab">{last.label}</text>
    </svg>
  );
}

function DonutChart({ chart, fmt }: { chart: AiChart; fmt: (v: number) => string }) {
  const total = chart.points.reduce((s, p) => s + p.value, 0) || 1;
  const R = 34;
  const C = 2 * Math.PI * R;
  const lengths = chart.points.map((p) => (p.value / total) * C);
  // Where each segment starts along the ring: the lengths before it.
  const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="fx-ai-donut">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r={R} className="fx-ai-donut-track" />
        {chart.points.map((p, i) => (
          <circle
            key={p.label} cx="50" cy="50" r={R}
            // As a style, not the `stroke` attribute: `var()` inside an SVG
            // presentation attribute is not honoured by every engine.
            style={{ stroke: SERIES[i % SERIES.length] }}
            strokeDasharray={`${lengths[i]} ${C - lengths[i]}`}
            strokeDashoffset={-starts[i]}
            className="fx-ai-donut-seg"
          />
        ))}
      </svg>
      <ul className="fx-ai-legend">
        {chart.points.map((p, i) => (
          <li key={p.label}>
            <span className="fx-ai-swatch" style={{ background: SERIES[i % SERIES.length] }} aria-hidden="true" />
            <span className="fx-ai-legend-l">{p.label}</span>
            <span className="fx-ai-legend-v">{fmt(p.value)} · {Math.round((p.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const PANEL_STYLES = `
.fx-ai-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:var(--z-panel);
  animation:fxAiFade .2s ease both;backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);}
@keyframes fxAiFade{from{opacity:0}to{opacity:1}}
.fx-ai-card{position:fixed;z-index:calc(var(--z-panel) + 1);display:flex;flex-direction:column;
  background:var(--card-solid,#15151A);border:1px solid var(--hair);color:var(--ink);
  box-shadow:0 30px 80px -24px rgba(0,0,0,.75);animation:fxAiIn .26s cubic-bezier(0.23, 1, 0.32, 1) both;}
@keyframes fxAiIn{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}

/* Mobile-first: a sheet that stops short of the status bar. */
.fx-ai-card{left:0;right:0;bottom:0;top:calc(8dvh + var(--fx-safe-top));border-radius:18px 18px 0 0;
  padding-bottom:var(--fx-safe-bottom);}
@media(min-width:768px){
  .fx-ai-card{left:auto;right:20px;bottom:20px;top:auto;padding-bottom:0;width:min(430px,calc(100vw - 40px));
    height:min(660px,calc(100dvh - 40px));border-radius:18px;}
}

@media(max-width:767px){.fx-ai-head{touch-action:none;}}
.fx-ai-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;
  padding:14px 14px 12px 16px;border-bottom:1px solid var(--hair2);flex-shrink:0;}
.fx-ai-title{display:flex;align-items:center;gap:10px;min-width:0;}
.fx-ai-mark{width:28px;height:28px;border-radius:9px;display:flex;align-items:center;justify-content:center;
  background:var(--gold-bg);color:var(--gold);flex-shrink:0;}
.fx-ai-title h2{font-size:14.5px;font-weight:700;margin:0;letter-spacing:-.01em;}
.fx-ai-title p{font-size:11.5px;color:var(--ink3);margin:2px 0 0;}
.fx-ai-headbtns{display:flex;align-items:center;gap:4px;flex-shrink:0;}
.fx-ai-ghost{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:30px;padding:5px 10px;
  border-radius:9px;border:1px solid transparent;background:transparent;color:var(--ink2);
  font-size:12px;font-weight:600;font-family:inherit;cursor:pointer;transition:background .15s,color .15s;}
@media (hover: hover) and (pointer: fine){
.fx-ai-ghost:hover{background:var(--fill-06);color:var(--ink);}}
.fx-ai-ghost.danger{color:var(--red);}

.fx-ai-log{flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px;
  overscroll-behavior:contain;-webkit-overflow-scrolling:touch;}
.fx-ai-turn{display:flex;flex-direction:column;gap:8px;max-width:100%;}
.fx-ai-turn.user{align-items:flex-end;}
.fx-ai-bubble{max-width:92%;padding:10px 13px;border-radius:14px;font-size:13.5px;line-height:1.6;
  background:var(--well);border:1px solid var(--well-border);overflow-wrap:anywhere;}
.fx-ai-turn.user .fx-ai-bubble{background:var(--gold-bg);border-color:color-mix(in srgb,var(--gold) 28%,transparent);}
.fx-ai-bubble.is-bad{border-color:color-mix(in srgb,var(--red) 35%,transparent);color:var(--ink2);}
.fx-ai-bubble p{margin:0 0 8px;}
.fx-ai-bubble p:last-child{margin-bottom:0;}

.fx-ai-primer{border-top:1px dashed var(--hair2);padding-top:11px;margin-top:2px;}
.fx-ai-primer-head{display:flex;align-items:center;gap:6px;margin:0 0 8px;font-size:11px;font-weight:700;
  color:var(--ink2);text-transform:uppercase;letter-spacing:.04em;}
.fx-ai-primer-head svg{color:var(--gold);flex-shrink:0;}

.fx-ai-empty{padding:6px 0;}
.fx-ai-lead{font-size:15px;font-weight:700;margin:0 0 6px;}
.fx-ai-empty .note{margin-bottom:12px;line-height:1.55;}
.fx-ai-review{display:inline-flex;align-items:center;gap:7px;padding:9px 14px;margin-bottom:12px;border-radius:980px;
  border:1px solid #B8962E;background:var(--gold);color:#1a1400;font-size:12.5px;font-weight:600;
  font-family:inherit;cursor:pointer;transition:background .15s;}
@media (hover: hover) and (pointer: fine){
.fx-ai-review:hover{background:#E0BC4B;}}
.fx-ai-chips{display:flex;flex-wrap:wrap;gap:6px;}
.fx-ai-chip{padding:7px 12px;border-radius:980px;border:1px solid var(--hair2);background:var(--card);
  color:var(--ink2);font-size:12px;font-weight:600;font-family:inherit;cursor:pointer;text-align:left;
  transition:background .15s,color .15s,border-color .15s;}
@media (hover: hover) and (pointer: fine){
.fx-ai-chip:hover:not(:disabled){background:var(--fill-06);color:var(--ink);border-color:var(--hair);}}
.fx-ai-chip:disabled{opacity:.5;cursor:default;}

.fx-ai-dots{display:inline-flex;gap:3px;margin-right:7px;vertical-align:middle;}
.fx-ai-dots i{width:5px;height:5px;border-radius:50%;background:var(--gold);display:block;
  animation:fxAiBlink 1.1s infinite ease-in-out both;}
.fx-ai-dots i:nth-child(2){animation-delay:.16s;}
.fx-ai-dots i:nth-child(3){animation-delay:.32s;}
@keyframes fxAiBlink{0%,80%,100%{opacity:.25}40%{opacity:1}}

.fx-ai-composer{display:flex;align-items:flex-end;gap:8px;padding:10px 12px;border-top:1px solid var(--hair2);flex-shrink:0;}
.fx-ai-composer textarea{flex:1;min-height:42px;max-height:140px;resize:none;padding:11px 13px;border-radius:12px;
  background:var(--fill-04);border:1px solid var(--fill-13);color:var(--ink);font-size:max(15px, var(--field-min-fs));font-family:inherit;
  line-height:1.45;outline:none;transition:border-color .2s,background .2s;}
.fx-ai-composer textarea:focus{border-color:var(--gold);background:var(--fill-06);}
.fx-ai-composer textarea:disabled{opacity:.6;cursor:not-allowed;}
.fx-ai-send{flex-shrink:0;width:42px;height:42px;border-radius:12px;border:1px solid #B8962E;background:var(--gold);
  color:#1a1400;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .15s,opacity .15s;}
.fx-ai-send:disabled{opacity:.4;cursor:default;}
.fx-ai-mic{flex-shrink:0;width:42px;height:42px;border-radius:12px;border:1px solid var(--fill-13);background:var(--fill-04);
  color:var(--ink2);display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .15s,color .15s,border-color .15s;}
@media (hover: hover) and (pointer: fine){
.fx-ai-mic:hover:not(:disabled){background:var(--fill-06);color:var(--ink);}}
.fx-ai-mic.is-on{background:var(--gold-bg);border-color:var(--gold);color:var(--gold);}
.fx-ai-mic:disabled{opacity:.4;cursor:default;}
.fx-ai-mic:focus-visible,.fx-ai-send:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}
.fx-ai-voice{margin:0 12px;padding:10px 12px 8px;border-top:1px solid var(--hair2);flex-shrink:0;}
.fx-ai-voice-row{display:flex;align-items:center;justify-content:space-between;gap:10px;}
.fx-ai-voice-status{display:flex;align-items:center;gap:8px;margin:0;font-size:12.5px;font-weight:600;color:var(--ink2);min-width:0;}
.fx-ai-voice-lang{flex-shrink:0;max-width:52%;min-height:44px;padding:0 10px;border-radius:10px;border:1px solid var(--fill-13);
  background:var(--fill-04);color:var(--ink);font-family:inherit;font-size:max(12.5px, var(--field-min-fs));}
.fx-ai-voice-lang:focus-visible{outline:2px solid var(--gold);outline-offset:1px;}
.fx-ai-voice-note{margin:6px 0 0;font-size:11px;line-height:1.45;color:var(--ink3);}
.fx-ai-voice-dismiss{margin-top:4px;min-height:44px;padding-left:0;}
.fx-ai-report{align-self:flex-start;min-height:24px;padding:2px 4px;border:none;background:none;
  color:var(--ink3);font:inherit;font-size:11px;cursor:pointer;text-decoration:underline;text-underline-offset:2px;}
@media (hover: hover) and (pointer: fine){
.fx-ai-report:hover{color:var(--ink2);}}
.fx-ai-report:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:4px;}
.fx-ai-reported{font-size:11.5px;color:var(--ink3);margin:0;}
.fx-ai-reported a{color:var(--accent-text);}
.fx-ai-foot{font-size:11px;color:var(--ink3);margin:0;padding:0 16px 12px;line-height:1.5;flex-shrink:0;}
.fx-ai-consent{margin:0 16px 10px;padding:14px;border-radius:14px;background:var(--well);border:1px solid var(--well-border);flex-shrink:0;}
.fx-ai-consent-head{margin:0 0 6px;font-size:14px;font-weight:700;color:var(--ink);}
.fx-ai-consent-body{margin:0 0 12px;font-size:12.5px;line-height:1.5;color:var(--ink2);}
.fx-ai-consent-actions{display:flex;flex-wrap:wrap;gap:8px;}
.fx-ai-consent-actions button{min-height:44px;}
.fx-ai-consent-note{margin:10px 0 0;font-size:11px;color:var(--ink3);}
.fx-ai-shell .fx-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}

/* Markdown inside a bubble */
.fx-md h3{font-size:13.5px;font-weight:700;margin:12px 0 6px;letter-spacing:-.01em;}
.fx-md h4{font-size:12.5px;font-weight:700;margin:10px 0 5px;color:var(--ink2);}
.fx-md > :first-child{margin-top:0;}
.fx-md ul,.fx-md ol{margin:0 0 8px;padding-left:19px;}
.fx-md li{margin-bottom:4px;}
.fx-md code{font-family:'Geist Mono',ui-monospace,monospace;font-size:12px;background:var(--fill-06);
  padding:1px 5px;border-radius:5px;}
.fx-md blockquote{margin:0 0 8px;padding-left:10px;border-left:2px solid var(--hair);color:var(--ink2);}
.fx-md hr{border:none;border-top:1px solid var(--hair2);margin:10px 0;}
.fx-md-tablewrap{overflow-x:auto;margin:0 0 8px;}
.fx-md table{border-collapse:collapse;width:100%;font-size:12px;}
.fx-md th,.fx-md td{text-align:left;padding:6px 9px;border-bottom:1px solid var(--hair2);white-space:nowrap;}
.fx-md th{font-weight:700;color:var(--ink2);font-size:11px;text-transform:uppercase;letter-spacing:.03em;}
.fx-md td{font-variant-numeric:tabular-nums;}

/* Evidence badge under an answer */
.fx-ai-conf{margin:10px 0 0;padding-top:8px;border-top:1px solid var(--hair2);
  font-size:11px;line-height:1.5;color:var(--ink3);}
.fx-ai-conf > span{font-weight:700;color:var(--ink);}
/* Which amounts trace to the user's records. Only data answers carry it, and
   those always carry the evidence badge, so it always sits directly under it. */
.fx-ai-ground{margin:4px 0 0;font-size:11px;line-height:1.5;color:var(--ink3);}
.fx-ai-ground svg{color:var(--green);vertical-align:-1px;}
.fx-ai-ground.is-partial{color:var(--ink2);}

/* The shape of an answer: headline, tiles, body, chart. */
.fx-ai-headline{font-size:14.5px;font-weight:700;line-height:1.4;letter-spacing:-.01em;margin:0 0 10px;color:var(--ink);}
.fx-ai-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:7px;margin:0 0 12px;}
.fx-ai-tile{margin:0;padding:9px 10px;border-radius:11px;background:var(--fill-04,rgba(127,127,127,.06));
  border:1px solid var(--hair2);min-width:0;}
.fx-ai-tile dt{font-size:11px;font-weight:600;color:var(--ink3);letter-spacing:.02em;text-transform:uppercase;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-ai-tile dd{margin:3px 0 0;font-size:16px;font-weight:750;font-variant-numeric:tabular-nums;letter-spacing:-.01em;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-ai-tile.is-good{border-color:color-mix(in srgb,var(--green) 30%,transparent);}
.fx-ai-tile.is-good dd{color:var(--green);}
.fx-ai-tile.is-warn{border-color:color-mix(in srgb,var(--orange) 30%,transparent);}
.fx-ai-tile.is-warn dd{color:var(--ink);}
.fx-ai-tile.is-bad{border-color:color-mix(in srgb,var(--red) 30%,transparent);}
.fx-ai-tile.is-bad dd{color:var(--red);}
.fx-ai-body.is-clamped{max-height:15em;overflow:hidden;
  -webkit-mask-image:linear-gradient(to bottom,#000 65%,transparent);mask-image:linear-gradient(to bottom,#000 65%,transparent);}
.fx-ai-more{margin:4px 0 0;padding:4px 0;border:none;background:none;color:var(--accent-text,var(--gold));
  font-size:12px;font-weight:650;font-family:inherit;cursor:pointer;}
@media (hover: hover) and (pointer: fine){
.fx-ai-more:hover{text-decoration:underline;}}

/* Assistant-supplied chart */
.fx-ai-chart{margin:10px 0 0;}
.fx-ai-chart figcaption{font-size:11px;font-weight:700;color:var(--ink2);margin-bottom:7px;
  text-transform:uppercase;letter-spacing:.03em;}
.fx-ai-chart dl{margin:0;display:grid;gap:6px;}
.fx-ai-chart-row{display:grid;grid-template-columns:minmax(64px,34%) 1fr;gap:9px;align-items:center;}
.fx-ai-chart dt{font-size:11.5px;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-ai-chart dd{margin:0;display:flex;align-items:center;gap:8px;min-width:0;}
.fx-ai-chart-bar{flex:1;height:7px;border-radius:5px;background:var(--fill-06);overflow:hidden;min-width:20px;}
.fx-ai-chart-bar > span{display:block;height:100%;border-radius:5px;background:var(--gold);}
.fx-ai-chart-v{font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums;flex-shrink:0;}
.fx-ai-illus{display:inline-block;margin-left:8px;padding:1px 7px;border-radius:980px;border:1px dashed var(--hair);
  font-size:11px;font-weight:600;color:var(--ink3);text-transform:none;letter-spacing:0;}
.fx-ai-chart.is-illustrative .fx-ai-chart-bar > span,
.fx-ai-chart.is-illustrative .fx-ai-stroke{opacity:.7;}
.fx-ai-line{display:block;width:100%;height:auto;overflow:visible;}
.fx-ai-axis{stroke:var(--hair2);stroke-width:1;}
.fx-ai-area{fill:color-mix(in srgb,var(--gold) 14%,transparent);stroke:none;}
.fx-ai-stroke{fill:none;stroke:var(--gold);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;}
.fx-ai-dot{fill:var(--gold);}
.fx-ai-lab{font-size:11px;fill:var(--ink3);font-family:inherit;}
.fx-ai-lab.strong{font-size:11px;font-weight:700;fill:var(--ink);}
.fx-ai-donut{display:flex;align-items:center;gap:14px;}
.fx-ai-donut svg{width:96px;height:96px;flex-shrink:0;transform:rotate(-90deg);}
.fx-ai-donut-track{fill:none;stroke:var(--fill-06);stroke-width:14;}
.fx-ai-donut-seg{fill:none;stroke-width:14;}
.fx-ai-legend{list-style:none;margin:0;padding:0;display:grid;gap:5px;min-width:0;flex:1;}
.fx-ai-legend li{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:7px;font-size:11.5px;}
.fx-ai-swatch{width:9px;height:9px;border-radius:3px;}
.fx-ai-legend-l{color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-ai-legend-v{font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;}

@media (prefers-reduced-motion:reduce){
  .fx-ai-card,.fx-ai-backdrop{animation:none;}
  .fx-ai-dots i{animation:none;opacity:.7;}
}
`;
