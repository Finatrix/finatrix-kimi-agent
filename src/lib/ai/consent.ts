/**
 * Explicit permission to send data to a third-party AI provider.
 *
 * Every FinatriX AI request leaves the device: the edge function forwards the
 * prompt to OpenRouter, which passes it to the AI model that answers. A question
 * carries figures from the user's tools; a statement import carries merchant and
 * payee names. App Review Guideline 5.1.2(i) requires an app to disclose where
 * personal data goes "including with third-party AI, and obtain explicit
 * permission before doing so" — a footnote under the composer is disclosure, not
 * permission.
 *
 * So permission is a stored, revocable yes, asked for at the moment it matters
 * and enforced in the transport (`requestCompletion`), not in each screen: no
 * future caller can forget to ask.
 *
 * A yes belongs to the account that gave it, and the signed-out device has a
 * separate one of its own. Signing out, deleting the account or signing in as
 * somebody else therefore never hands one person's permission to the next: they
 * are asked again. Nothing has to run at sign-out for that to hold. Like the
 * conversation (tools/ai/history.ts), it is kept on this device only and is
 * cleared with the browser's storage. Withdrawn from Settings → Privacy.
 *
 * Before 2.0.1 the yes was one per device ('1'). The first signed-in account to
 * read it takes it over, once, so a returning user is not asked again. It is
 * never read as the signed-out device's, and once taken no other account can
 * take it.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { isSupabaseConfigured, supabase } from '../supabase';

const KEY = 'fx_ai_consent';
const EVENT = 'fx:ai-consent';
/** The per-device yes stored before permission belonged to an account. */
const DEVICE_YES = '1';
/** Whose yes it is when nobody is signed in. Account ids are UUIDs, so never this. */
const SIGNED_OUT = 'signed-out';

/** Who has said yes on this device: account ids, and possibly `SIGNED_OUT`. */
type Consents = Record<string, 1>;

/** Who receives the data, in the words every consent surface uses. */
export const AI_RECIPIENT =
  'OpenRouter, an AI routing service, and the third-party AI model it sends your request to';

function ownerOf(userId: string | null | undefined): string {
  return userId || SIGNED_OUT;
}

function parse(raw: string | null): Consents {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v === 1)) as Consents;
  } catch {
    return {};
  }
}

/** False when storage refused the write. */
function write(consents: Consents): boolean {
  try {
    if (Object.keys(consents).length) localStorage.setItem(KEY, JSON.stringify(consents));
    else localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Everyone's answers, or null when storage cannot be read. A pre-2.0.1 yes is
 * handed to `owner` if that is a signed-in account, and stored that way before
 * it counts: one that cannot be stored as theirs could still be taken by the
 * next account, so it counts for nobody.
 */
function read(owner: string): Consents | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (raw !== DEVICE_YES) return parse(raw);
  if (owner === SIGNED_OUT) return {};
  const taken: Consents = { [owner]: 1 };
  return write(taken) ? taken : {};
}

/**
 * Has this account allowed FinatriX AI on this device? `userId` is the
 * signed-in account's id; null, undefined or '' asks about the signed-out
 * device.
 */
export function hasAiConsent(userId: string | null | undefined): boolean {
  const owner = ownerOf(userId);
  // Storage blocked: nothing can be remembered, so nothing was agreed to.
  return read(owner)?.[owner] === 1;
}

/** Record or withdraw one account's answer. Nobody else's changes. */
export function setAiConsent(userId: string | null | undefined, granted: boolean): void {
  const owner = ownerOf(userId);
  const consents = read(owner);
  if (consents) {
    if (granted) consents[owner] = 1;
    else delete consents[owner];
    // Storage blocked: the permission lasts as long as this answer does.
    write(consents);
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

/**
 * Whose permission a request made now needs: the signed-in account whose
 * session the transport will send, or null when nobody is signed in. Read from
 * that same stored session, so the account asked and the account checked cannot
 * differ. Never rejects.
 */
export async function aiConsentOwner(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/**
 * This account's current answer, kept in step across every component that
 * shows it, and re-read when a different account signs in or out.
 */
export function useAiConsent(userId: string | null | undefined): [boolean, (granted: boolean) => void] {
  const granted = useSyncExternalStore(subscribe, () => hasAiConsent(userId), () => false);
  const set = useCallback((next: boolean) => setAiConsent(userId, next), [userId]);
  return [granted, set];
}
