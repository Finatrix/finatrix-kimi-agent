import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import {
  SLOW_ROUTE_MS, isRouteLoadingSlow, subscribeRouteLoading, trackRouteLoad,
} from '../tools/lib/routeLoading';
import RouteLoadingBar from '../tools/ui/RouteLoadingBar';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('route loading cue', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('stays quiet when the page arrives within the delay', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const off = subscribeRouteLoading(onChange);
    const page = deferred<string>();
    const load = trackRouteLoad(() => page.promise)();
    vi.advanceTimersByTime(SLOW_ROUTE_MS - 50);
    page.resolve('page');
    await expect(load).resolves.toBe('page');
    vi.advanceTimersByTime(SLOW_ROUTE_MS * 3);
    expect(isRouteLoadingSlow()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    off();
  });

  it('turns on after the delay and off only when every page has arrived', async () => {
    vi.useFakeTimers();
    const a = deferred<string>();
    const b = deferred<string>();
    const loadA = trackRouteLoad(() => a.promise)();
    const loadB = trackRouteLoad(() => b.promise)();
    vi.advanceTimersByTime(SLOW_ROUTE_MS - 1);
    expect(isRouteLoadingSlow()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isRouteLoadingSlow()).toBe(true);
    a.resolve('a');
    await loadA;
    expect(isRouteLoadingSlow()).toBe(true); // b is still on its way
    b.resolve('b');
    await loadB;
    expect(isRouteLoadingSlow()).toBe(false);
  });

  it('clears after a failed download and passes the error on', async () => {
    vi.useFakeTimers();
    const page = deferred<string>();
    const load = trackRouteLoad(() => page.promise)();
    vi.advanceTimersByTime(SLOW_ROUTE_MS);
    expect(isRouteLoadingSlow()).toBe(true);
    page.reject(new Error('offline'));
    await expect(load).rejects.toThrow('offline');
    expect(isRouteLoadingSlow()).toBe(false);
  });

  it('shows the bar and says "Loading page" only while a download is slow', async () => {
    vi.useFakeTimers();
    const { container } = render(<RouteLoadingBar />);
    const bar = container.querySelector<HTMLElement>('.fx-route-loading')!;
    expect(bar).toHaveAttribute('aria-live', 'polite');
    expect(bar).not.toHaveAttribute('role'); // never a second status beside the page's own
    expect(bar).not.toHaveAttribute('data-active');
    expect(bar).toBeEmptyDOMElement();

    const page = deferred<string>();
    const load = trackRouteLoad(() => page.promise)();
    act(() => { vi.advanceTimersByTime(SLOW_ROUTE_MS); });
    expect(bar).toHaveAttribute('data-active');
    expect(bar).toHaveTextContent('Loading page');

    await act(async () => { page.resolve('page'); await load; });
    expect(bar).not.toHaveAttribute('data-active');
    expect(bar).toBeEmptyDOMElement();
  });
});
