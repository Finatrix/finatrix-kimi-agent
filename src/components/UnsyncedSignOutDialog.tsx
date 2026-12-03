import { useEffect, useRef } from 'react';
import Button from './Button';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useDialogFocus } from '../hooks/useDialogFocus';

export type UnsyncedChoice = 'backup' | 'erase' | 'cancel';

/**
 * Asked before signing out when changes on this device have not reached the
 * account: offline, or the save failed. Signing out removes the account's data
 * from the device, so losing those changes is the person's choice, never a
 * side effect. Shown by AuthProvider, whichever screen the sign-out came from.
 *
 * While a backup runs the buttons are aria-disabled rather than disabled, so
 * focus stays on them instead of falling back to the page.
 */
export default function UnsyncedSignOutDialog({ busy, retryFailed, refused = false, onChoose }: {
  busy: boolean;
  /** "Back up and sign out" was tried and still could not save. */
  retryFailed: boolean;
  /** A group refused some changes, so no backup can send them. */
  refused?: boolean;
  onChoose: (choice: UnsyncedChoice) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useBodyScrollLock(true);
  // Cancel is the safe default: Enter on an untouched dialog keeps everything.
  useDialogFocus({ containerRef: cardRef, open: true, initialFocusRef: cancelRef });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onChoose('cancel'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onChoose]);

  const choose = (choice: UnsyncedChoice) => { if (!busy) onChoose(choice); };
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const wide = 'w-full font-mono text-[12px] uppercase tracking-[0.1em] py-3.5 rounded-full';

  // z 330, like the sign-up prompt: above the floating docks and the undo bar.
  return (
    <div className="fixed inset-0 z-[330] flex items-center justify-center p-5" style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(6px)' }}>
      <div
        ref={cardRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="fx-unsynced-title"
        aria-describedby="fx-unsynced-desc"
        className="relative w-full max-w-[420px] rounded-3xl border border-hairline bg-surface-3 p-7 shadow-[var(--shadow-3)]"
      >
        <h2 id="fx-unsynced-title" className="text-[19px] font-semibold tracking-[-0.01em] text-ink">
          Some changes aren’t backed up
        </h2>
        <p id="fx-unsynced-desc" className="mt-3 text-[14px] leading-relaxed text-ink-2">
          {offline ? 'You’re offline, so changes you made' : 'Changes you made'} on this device haven’t reached your
          account yet. Signing out removes your data from this device, so those changes would be lost.
        </p>
        {refused && (
          <p className="mt-3 text-[14px] leading-relaxed text-ink-2">
            A group refused some of your changes, so backing up can’t send them. To keep them, cancel and open Groups.
          </p>
        )}
        {retryFailed && !busy && (
          <p role="alert" className="mt-3 text-[13px] leading-relaxed text-[color:var(--status-danger)]">
            Still couldn’t back up. Check your connection, then try again.
          </p>
        )}
        <p role="status" className="sr-only">{busy ? 'Backing up your changes…' : ''}</p>

        <div className="mt-6 flex flex-col gap-2.5">
          <Button variant="gold" aria-disabled={busy} onClick={() => choose('backup')} className={`${wide}${busy ? ' opacity-60' : ''}`}>
            {busy ? 'Backing up…' : 'Back up and sign out'}
          </Button>
          <Button
            variant="plain"
            aria-disabled={busy}
            onClick={() => choose('erase')}
            className={`${wide} border border-[color:var(--status-danger)] text-[color:var(--status-danger)]${busy ? ' opacity-60' : ''}`}
          >
            Sign out and erase them
          </Button>
          <Button ref={cancelRef} variant="plain" aria-disabled={busy} onClick={() => choose('cancel')} className="w-full min-h-[44px] py-3 text-[13px] text-ink-3 hover:text-ink transition-colors">
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
