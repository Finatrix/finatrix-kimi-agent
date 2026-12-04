import { useRef, useState, type ChangeEvent } from 'react';
import { Icon } from './Icon';
import { ToolSheet } from './ToolSheet';
import { isNativeApp } from '../../native/platform';
import { useOptionalToast } from './Toast';
import {
  BACKUP_MAX_BYTES, RESTORE_ERRORS,
  dismissUndo, loadUndo, parseBackup, previewRestore, restoreBackup, undoRestore,
  type ParsedBackup, type RestorePreview,
} from '../lib/backupRestore';

/**
 * Settings → Restore from backup, and the Undo that follows it.
 *
 * The file is checked completely before anything is shown; the sheet then
 * lists what will change, and Cancel is focused so nothing happens by
 * accident. All the rules live in lib/backupRestore.ts.
 */

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : iso;
}

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

const ACTION = { minHeight: 44 } as const;

export function BackupRestore({ signedIn, onRestored }: {
  signedIn: boolean;
  /** Runs after a restore or an undo changed the data, so the page can re-read it. */
  onRestored: () => void;
}) {
  const { notify } = useOptionalToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ backup: ParsedBackup; preview: RestorePreview } | null>(null);
  const [undo, setUndo] = useState(loadUndo);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // choosing the same file again still fires a change
    if (!file) return;
    setError('');
    setStatus('');
    if (file.size > BACKUP_MAX_BYTES) { setError(RESTORE_ERRORS.tooLarge); return; }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      setError('The file could not be read. Please try again.');
      return;
    }
    const parsed = parseBackup(text);
    if (!parsed.ok) { setError(parsed.error); return; }
    setPending({ backup: parsed.backup, preview: previewRestore(parsed.backup) });
  };

  const confirm = () => {
    if (!pending) return;
    const result = restoreBackup(pending.backup);
    setPending(null);
    if (!result.ok) { setError(result.error); return; }
    setUndo(loadUndo());
    setStatus('Backup restored. You can undo this below.');
    notify('Backup restored', 'ok');
    onRestored();
  };

  const onUndo = () => {
    const result = undoRestore();
    if (!result.ok) { setError(result.error); setUndo(loadUndo()); return; }
    setUndo(null);
    setStatus('Restore undone. Your earlier data is back.');
    notify('Restore undone', 'ok');
    onRestored();
  };

  const onKeep = () => {
    dismissUndo();
    setUndo(null);
    setStatus('');
  };

  const changes = pending?.preview.changes ?? [];

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => inputRef.current?.click()}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
        aria-describedby={error ? 'fx-restore-error' : undefined}
      >
        <Icon name="refresh" size={15} />Restore from backup…
      </button>
      <input
        ref={inputRef}
        type="file"
        // Phone file pickers often label a .json file with another type and
        // grey it out, so the apps take any file; the check below decides.
        accept={isNativeApp() ? undefined : 'application/json,.json'}
        onChange={onFile}
        hidden
        tabIndex={-1}
        aria-label="Backup file"
        data-testid="fx-restore-file"
      />

      <div style={{ flexBasis: '100%' }}>
        {error && <p id="fx-restore-error" role="alert" className="note" style={{ color: 'var(--red)', margin: '10px 0 0' }}>{error}</p>}
        <p role="status" className="note" style={{ margin: status ? '10px 0 0' : 0 }}>{status}</p>
        {undo && (
          <div className="tip tip-info" style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <span style={{ flex: '1 1 200px' }}>
              Backup restored {when(undo.at)}. Undo puts back what you had just before; anything changed since is replaced too.
            </span>
            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="btn btn-sm" style={{ ...ACTION, width: 'auto' }} onClick={onUndo}>Undo restore</button>
              <button type="button" className="btn btn-ghost btn-sm" style={{ ...ACTION, width: 'auto' }} onClick={onKeep}>Keep restored data</button>
            </span>
          </div>
        )}
      </div>

      {pending && (
        <ToolSheet
          title="Restore this backup?"
          description={`Backup from ${when(pending.preview.exportedAt)}.`}
          onClose={() => setPending(null)}
          initialFocus="[data-restore-cancel]"
          footer={(
            <>
              <button type="button" className="btn btn-ghost btn-sm" style={ACTION} onClick={() => setPending(null)} data-restore-cancel>
                Cancel
              </button>
              {changes.length > 0 && (
                <button type="button" className="btn btn-sm" style={ACTION} onClick={confirm}>Restore backup</button>
              )}
            </>
          )}
        >
          {changes.length ? (
            <>
              <p style={{ margin: '0 0 8px', fontSize: 14 }}>This replaces:</p>
              <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
                {changes.map((c) => (
                  <li key={c.key} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '2px 12px', padding: '7px 0', borderBottom: '1px solid var(--hair2)', fontSize: 13 }}>
                    <span style={{ fontWeight: 600 }}>{c.label}</span>
                    <span className="note" style={{ margin: 0 }}>{c.detail}</span>
                  </li>
                ))}
              </ul>
              <p className="note" style={{ margin: 0 }}>
                Anything not in the backup stays as it is. Amounts come back exactly as saved; nothing is converted.
                {signedIn ? ' Because you are signed in, your account and your other devices get the restored data too.' : ''}
                {' '}You can undo this afterwards.
              </p>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 14 }}>This backup matches what is already saved here. There is nothing to restore.</p>
          )}
        </ToolSheet>
      )}
    </>
  );
}
