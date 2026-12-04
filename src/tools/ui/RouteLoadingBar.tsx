import { useSyncExternalStore } from 'react';
import { isRouteLoadingSlow, subscribeRouteLoading } from '../lib/routeLoading';

/**
 * The header's loading bar, shown while a page's code is still downloading
 * after 300ms (see lib/routeLoading). The status region stays mounted, so a
 * screen reader hears "Loading page" when the text appears in it.
 */
export default function RouteLoadingBar() {
  const slow = useSyncExternalStore(subscribeRouteLoading, isRouteLoadingSlow, () => false);
  return (
    <div className="fx-route-loading" role="status" data-active={slow || undefined}>
      {slow && <span className="sr-only">Loading page</span>}
    </div>
  );
}
