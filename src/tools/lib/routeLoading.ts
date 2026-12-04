/**
 * Which tool pages are still downloading, for the header's loading bar.
 *
 * A tab switch is a transition: React keeps the page being left on screen until
 * the next one's code is ready. That is instant when the code is cached, as it
 * always is in the apps, but on a slow website connection the tap would show
 * nothing at all. Wrapping each page's import here lets the shell say so, and
 * only once the wait is long enough to notice (SLOW_ROUTE_MS), so a fast switch
 * never flickers a bar.
 */

/** How long a page may take to arrive before the bar appears. */
export const SLOW_ROUTE_MS = 300;

let pending = 0;
let slow = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setSlow(next: boolean) {
  if (slow === next) return;
  slow = next;
  listeners.forEach((listener) => listener());
}

/** Wrap a lazy page's import so that its download counts as pending. */
export function trackRouteLoad<T>(load: () => Promise<T>): () => Promise<T> {
  return () => {
    pending += 1;
    // React calls this while rendering, so nothing is announced from here:
    // only the timer and the settled download change the state.
    if (pending === 1) timer = setTimeout(() => setSlow(pending > 0), SLOW_ROUTE_MS);
    return load().finally(() => {
      pending -= 1;
      if (pending === 0) {
        clearTimeout(timer);
        setSlow(false);
      }
    });
  };
}

export function subscribeRouteLoading(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isRouteLoadingSlow(): boolean {
  return slow;
}
