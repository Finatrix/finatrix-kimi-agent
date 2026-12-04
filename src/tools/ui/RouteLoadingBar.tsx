import { useSyncExternalStore } from 'react';
import { isRouteLoadingSlow, subscribeRouteLoading } from '../lib/routeLoading';

/**
 * The header's loading bar, shown while a page's code is still downloading
 * after 300ms (see lib/routeLoading). The live region stays mounted, so a
 * screen reader hears "Loading page" when the text appears in it. It is a
 * plain live region, not a status role, so a page's own status message stays
 * the only one on screen.
 */
export default function RouteLoadingBar() {
  const slow = useSyncExternalStore(subscribeRouteLoading, isRouteLoadingSlow, () => false);
  return (
    <div className="fx-route-loading" aria-live="polite" data-active={slow || undefined}>
      {slow && <span className="sr-only">Loading page</span>}
    </div>
  );
}
