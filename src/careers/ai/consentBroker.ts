/**
 * Asks for AI permission at the moment a Careers action needs it, instead of
 * failing with "go to Settings first".
 *
 * The transport (`src/lib/ai/transport.ts`) still refuses every request until
 * the stored permission is yes — that stays the single enforcement point. This
 * broker only lets the Careers adapter pause, show the question (the
 * `AiConsentPrompt` mounted by the Careers shell), and carry on if the answer is
 * yes. With no prompt mounted (tests, other surfaces) it answers no at once,
 * so behaviour there is exactly what it was.
 *
 * The yes is recorded here, for the account whose session the waiting request
 * will use, because permission belongs to an account (lib/ai/consent.ts).
 */
import { aiConsentOwner, hasAiConsent, setAiConsent } from '../../lib/ai/consent';

type Asker = () => Promise<boolean>;

let asker: Asker | null = null;
let pending: Promise<boolean> | null = null;

/** Registered by the mounted prompt; returns the unregister function. */
export function registerAiConsentAsker(fn: Asker): () => void {
  asker = fn;
  return () => {
    if (asker === fn) asker = null;
  };
}

/** True when permission is (now) given. Concurrent callers share one question. */
export async function ensureAiConsent(): Promise<boolean> {
  const owner = await aiConsentOwner();
  // A guest is told to sign in by the transport, not asked to agree to
  // something they cannot use yet — or asked twice, once more after signing in.
  if (!owner) return false;
  if (hasAiConsent(owner)) return true;
  if (!asker) return false;
  if (!pending) {
    pending = asker()
      .then((granted) => {
        if (granted) setAiConsent(owner, true);
        return granted;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}
