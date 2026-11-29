import { useEffect, useState } from 'react';
import { loadPushDevice } from '../../../lib/groupPushDevice';
import { isNativeApp } from '../../../native/platform';

const NOT_SAVED = 'Couldn’t save that. Check your connection and try again.';

/**
 * The switch for group notifications on this phone. Shows nothing at all
 * unless notifications can really arrive here (`pushAvailable`), or they are
 * already on and can be turned off.
 */
export function PushCard({ uid }: { uid: string }) {
  const [available, setAvailable] = useState(false);
  const [device, setDevice] = useState(loadPushDevice);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const on = device?.uid === uid;

  useEffect(() => {
    if (!isNativeApp()) return;
    let live = true;
    void import('../../../lib/groupPush')
      .then(({ pushAvailable }) => pushAvailable())
      .then((ok) => { if (live) setAvailable(ok); })
      .catch(() => {});
    return () => { live = false; };
  }, [uid]);

  if (!isNativeApp() || (!available && !on)) return null;

  // A change made while the last one is saving is ignored, not queued. The
  // boxes stay enabled: disabling the focused one would drop keyboard focus.
  const change = async (act: (push: typeof import('../../../lib/groupPush')) => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      setProblem(await act(await import('../../../lib/groupPush')));
    } catch {
      setProblem(NOT_SAVED);
    }
    setDevice(loadPushDevice());
    setBusy(false);
  };

  return (
    <section className="card" style={{ marginBottom: 14 }} aria-labelledby="grp-push-h" aria-busy={busy}>
      <h2 id="grp-push-h" style={{ fontSize: 14, fontWeight: 700, margin: '0 0 8px' }}>Notifications</h2>
      <label className="fx-checkrow" style={{ marginBottom: 4 }}>
        <input type="checkbox" className="fx-check" checked={on} aria-disabled={busy} aria-describedby="grp-push-note"
          onChange={(e) => {
            const wanted = e.target.checked;
            void change(async (push) => {
              if (!wanted) return (await push.disablePush()) ? '' : NOT_SAVED;
              const result = await push.enablePush(uid);
              if (result === 'denied') {
                return 'Notifications are off for FinatriX in your phone’s settings. Allow them there, then try again.';
              }
              return result === 'on' ? '' : 'Couldn’t turn notifications on. Check your connection and try again.';
            });
          }} />
        <span>Tell me about group activity</span>
      </label>
      <p id="grp-push-note" className="note" style={{ margin: '0 0 8px' }}>
        New expenses, splits, settle-ups and goal savings that other members add, in all your groups.
        Signing out turns this off.
      </p>
      {on && (
        <>
          <label className="fx-checkrow" style={{ marginBottom: 4 }}>
            <input type="checkbox" className="fx-check" checked={device.details} aria-disabled={busy} aria-describedby="grp-push-private"
              onChange={(e) => {
                const wanted = e.target.checked;
                void change(async (push) => ((await push.setPushDetails(wanted)) ? '' : NOT_SAVED));
              }} />
            <span>Show names and amounts</span>
          </label>
          <p id="grp-push-private" className="note" style={{ margin: 0 }}>
            When this is off, a notification only says there’s something new: no names, amounts or group names
            on your lock screen.
          </p>
        </>
      )}
      <p className="note" role="status" style={{ margin: busy || problem ? '8px 0 0' : 0 }}>{busy ? 'Saving…' : problem}</p>
    </section>
  );
}
