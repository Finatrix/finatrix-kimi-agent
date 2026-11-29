import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { loadPushDevice } from '../lib/groupPushDevice';

/**
 * Keeps this phone's group notifications with the person signed in on it (see
 * `syncPush`). Rendered only inside the apps, and does nothing, loading
 * nothing, unless notifications were turned on here.
 */
export default function PushSync() {
  const { user, loading, configured } = useAuth();
  const uid = user?.id ?? null;
  useEffect(() => {
    if (!configured || loading || !loadPushDevice()) return;
    void import('../lib/groupPush').then(({ syncPush }) => syncPush(uid)).catch(() => {});
  }, [uid, loading, configured]);
  return null;
}
