import { useEffect } from 'react';
import { nativePlatform } from '../../native/platform';
import { onLocalWrite } from './storage';
import { affectsWatch, currentWatchContext } from './watchData';
import { ingestWatchExpenses } from './watchInbox';

/**
 * Take in expenses waiting in the native watch inbox and acknowledge them.
 * Returns how many were newly added to the ledger. Never throws: anything not
 * taken in stays in the native inbox for next time.
 */
export async function takeWatchExpenses(cancelled: () => boolean = () => false): Promise<number> {
  try {
    const { drainWatchInbox, ackWatchExpenses } = await import('../../native/watch');
    const raw = await drainWatchInbox();
    if (cancelled() || raw.length === 0) return 0;
    const result = ingestWatchExpenses(raw);
    await ackWatchExpenses(result.ack);
    return result.added.length;
  } catch {
    /* Left in the native inbox; tried again next time. */
    return 0;
  }
}

/**
 * Keeps the watch app (Apple Watch or Wear OS) in step with the records, and
 * takes in expenses added on the watch. Mounted once by the tools shell next to
 * `useWidgetSync`; does nothing in a browser. Debounced like the widget: an
 * import writes hundreds of entries in a burst.
 *
 * Taking in is idempotent (watchInbox.ts), so running it on every foreground,
 * on every "new from the watch" event and on mount cannot add an entry twice.
 */
export function useWatchSync(): void {
  useEffect(() => {
    if (!nativePlatform()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let busy = false;

    const take = async () => {
      if (busy) return;
      busy = true;
      try {
        await takeWatchExpenses(() => cancelled);
      } finally {
        busy = false;
      }
    };

    const publish = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void import('../../native/watch')
          .then(({ publishWatch }) => { if (!cancelled) return publishWatch(currentWatchContext()); })
          .catch(() => {});
      }, 800);
    };

    void take();
    publish();
    const off = onLocalWrite((key) => { if (affectsWatch(key)) publish(); });
    const onVisible = () => { if (document.visibilityState === 'visible') { void take(); publish(); } };
    document.addEventListener('visibilitychange', onVisible);
    let offInbox = () => {};
    void import('../../native/watch').then(({ onWatchExpenses }) => {
      if (!cancelled) offInbox = onWatchExpenses(() => { void take(); });
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      off();
      offInbox();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
