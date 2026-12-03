// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://finatrix.co';

function worker() {
  const cache = {
    match: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    add: vi.fn().mockResolvedValue(undefined),
    keys: vi.fn().mockResolvedValue([]),
    delete: vi.fn().mockResolvedValue(true),
  };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    keys: vi.fn().mockResolvedValue([]),
    delete: vi.fn().mockResolvedValue(true),
  };
  const fetch = vi.fn().mockResolvedValue(new Response('online content'));
  type Event = { request?: Request; waitUntil: (promise: Promise<unknown>) => void; respondWith: (promise: Promise<Response>) => void };
  const listeners = new Map<string, (event: Event) => void>();
  // Browser workers resolve relative Request URLs against their own origin.
  class WorkerRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, origin) : input, init);
    }
  }
  runInNewContext(source, {
    self: { location: { origin }, addEventListener: (name: string, callback: (event: Event) => void) => listeners.set(name, callback) },
    caches, fetch, Request: WorkerRequest, Response, URL, AbortController, setTimeout, clearTimeout,
  });
  function dispatch(name: string, request?: Request) {
    const pending: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    listeners.get(name)!({ request, waitUntil: p => pending.push(p), respondWith: p => { response = p; } });
    return { response: () => response!, settled: () => Promise.all(pending), pending };
  }
  function get(path: string, navigate = false) {
    const request = new Request(new URL(path, origin));
    if (navigate) Object.defineProperty(request, 'mode', { value: 'navigate' });
    return dispatch('fetch', request);
  }
  /** Deliver a page → worker message, collecting what it asks to be kept alive for. */
  function message(data: unknown, waitUntil: (promise: Promise<unknown>) => void) {
    (listeners.get('message') as unknown as (event: { data: unknown; waitUntil: typeof waitUntil }) => void)({ data, waitUntil });
  }
  return { cache, caches, fetch, get, dispatch, message };
}

describe('the Worker API routes', () => {
  // /api/fx/latest changes daily. Answered from the runtime cache, the app's
  // once-a-day check would always read the previous day's rates.
  it('are left to the network, never answered or stored by the worker', () => {
    const w = worker();
    const event = w.get('/api/fx/latest');
    // No respondWith at all: the browser fetches it as if no worker existed.
    expect(event.response()).toBeUndefined();
    expect(w.caches.open).not.toHaveBeenCalled();
    expect(w.fetch).not.toHaveBeenCalled();
  });
});

describe('service worker storage failures', () => {
  it.each([
    ['/tools/budget', true],
    ['/assets/app.js', false],
    ['/manifest.webmanifest', false],
  ])('still serves online %s when CacheStorage is unavailable', async (path, navigate) => {
    const w = worker();
    w.caches.open.mockRejectedValue(new Error('Storage disabled'));
    const event = w.get(path, navigate);
    expect(await (await event.response()).text()).toBe('online content');
    await event.settled();
  });

  it.each([
    ['/tools/budget', true],
    ['/assets/app.js', false],
    ['/manifest.webmanifest', false],
  ])('still serves online %s when cache writes exceed quota', async (path, navigate) => {
    const w = worker();
    w.cache.put.mockRejectedValue(new Error('QuotaExceededError'));
    const event = w.get(path, navigate);
    expect(await (await event.response()).text()).toBe('online content');
    await event.settled();
  });

  it('shows the offline message when both storage and network are unavailable', async () => {
    const w = worker();
    w.caches.open.mockRejectedValue(new Error('Storage disabled'));
    w.fetch.mockRejectedValue(new Error('Offline'));
    const response = await w.get('/tools/budget', true).response();
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('You are offline');
  });

  it('serves the cached shell when the network is unavailable', async () => {
    const w = worker();
    w.cache.match.mockResolvedValue(new Response('saved shell'));
    w.fetch.mockRejectedValue(new Error('Offline'));
    expect(await (await w.get('/tools/budget', true).response()).text()).toBe('saved shell');
  });

  it('serves a cached build asset without requiring the network', async () => {
    const w = worker();
    w.cache.match.mockResolvedValue(new Response('saved script'));
    expect(await (await w.get('/assets/app.js').response()).text()).toBe('saved script');
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it('returns an online asset even when cache lookup fails', async () => {
    const w = worker();
    w.cache.match.mockRejectedValue(new Error('Cache read failed'));
    const event = w.get('/assets/app.js');
    expect(await (await event.response()).text()).toBe('online content');
    await event.settled();
  });

  it('keeps successful asset cache writes alive after returning the response', async () => {
    const w = worker();
    let finish!: () => void;
    w.cache.put.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    const event = w.get('/assets/app.js');
    expect(await (await event.response()).text()).toBe('online content');
    expect(event.pending.length).toBeGreaterThan(0);
    finish();
    await event.settled();
  });
});

describe('a web page answered in place of a build asset', () => {
  const page = () => new Response('<!doctype html><div id="root"></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const script = () => new Response('export default 1', { headers: { 'content-type': 'text/javascript' } });

  it('is passed through but never stored as the asset', async () => {
    // A host with an SPA fallback answers a chunk a deploy removed with its
    // shell, under a 200. Stored cache-first, that page WAS the chunk from then
    // on: it could not load again even after the real file came back.
    const w = worker();
    w.fetch.mockResolvedValue(page());
    const event = w.get('/assets/StatementImport-abc123.js');
    expect((await event.response()).headers.get('content-type')).toContain('text/html');
    await event.settled();
    expect(w.cache.put).not.toHaveBeenCalled();
  });

  it('is thrown out and refetched when an earlier worker already stored it', async () => {
    const w = worker();
    w.cache.match.mockResolvedValue(page());
    w.fetch.mockResolvedValue(script());
    const event = w.get('/assets/StatementImport-abc123.js');
    expect(await (await event.response()).text()).toBe('export default 1');
    await event.settled();
    expect(w.cache.delete).toHaveBeenCalled();
    expect(w.cache.put).toHaveBeenCalledTimes(1);
  });

  it('is not stored by the warm-up either', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(page());
    const pending: Promise<unknown>[] = [];
    w.message({ type: 'fx-warm', urls: ['/assets/StatementImport-abc123.js'] }, (p) => pending.push(p));
    await Promise.all(pending);
    expect(w.fetch).toHaveBeenCalledTimes(1);
    expect(w.cache.put).not.toHaveBeenCalled();
    expect(w.cache.add).not.toHaveBeenCalled();
  });

  it('still stores a real asset from the warm-up', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(script());
    const pending: Promise<unknown>[] = [];
    w.message({ type: 'fx-warm', urls: ['/assets/StatementImport-abc123.js'] }, (p) => pending.push(p));
    await Promise.all(pending);
    expect(w.cache.put).toHaveBeenCalledTimes(1);
  });
});

describe('service worker update installation', () => {
  it('finishes installation when the shell and its entry assets are cached', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('<script src="/assets/entry.js"></script><link href="/assets/style.css">'));
    await w.dispatch('install').settled();
    expect(w.cache.add).toHaveBeenCalledWith('/assets/entry.js');
    expect(w.cache.add).toHaveBeenCalledWith('/assets/style.css');
    expect(w.cache.put).toHaveBeenCalledWith('/index.html', expect.any(Response));
  });

  it('does not activate an update whose shell failed to download', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('unavailable', { status: 503 }));
    await expect(w.dispatch('install').settled()).rejects.toThrow();
  });

  it('does not replace the working shell with an HTML error page returned as 200', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('<html><body>Temporarily unavailable</body></html>'));
    await expect(w.dispatch('install').settled()).rejects.toThrow();
    expect(w.cache.put).not.toHaveBeenCalled();
  });

  it('does not activate an update with missing entry assets', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('<script src="/assets/entry.js"></script>'));
    w.cache.add.mockRejectedValue(new Error('Offline'));
    await expect(w.dispatch('install').settled()).rejects.toThrow();
  });
});

describe('the stored offline shell (m124)', () => {
  it('is not overwritten by the page last visited, which carries that page\'s own title', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('<title>Budget Builder | FinatriX</title>', { status: 200 }));
    const event = w.get('/tools/budget', true);
    expect(await (await event.response()).text()).toContain('Budget Builder');
    await event.settled();
    expect(w.cache.put).not.toHaveBeenCalled();
  });

  it('is stored at install as a plain response, never one that followed a redirect', async () => {
    const w = worker();
    // The host answers /index.html with a redirect to /: what fetch hands back
    // has `redirected` set, and such a response cannot answer a navigation.
    const followed = new Response('<script src="/assets/entry.js"></script>');
    Object.defineProperty(followed, 'redirected', { value: true });
    w.fetch.mockResolvedValue(followed);
    await w.dispatch('install').settled();
    const stored = w.cache.put.mock.calls.find(([key]) => key === '/index.html')?.[1] as Response;
    expect(stored.redirected).toBe(false);
    expect(await stored.text()).toContain('/assets/entry.js');
  });
});

describe('the page\'s update check (m125)', () => {
  it('goes to the network untouched and is never stored, so it cannot push icons out of the cache', () => {
    const w = worker();
    const request = new Request(new URL(`/index.html?build-check=${Date.now()}`, origin), { cache: 'no-store' });
    const event = w.dispatch('fetch', request);
    expect(event.response()).toBeUndefined();
    expect(w.caches.open).not.toHaveBeenCalled();
  });

  it('while ordinary files (icons, the manifest) are still kept', async () => {
    const w = worker();
    const event = w.get('/icons/icon-192.png');
    await (await event.response()).text();
    await event.settled();
    expect(w.cache.put).toHaveBeenCalled();
  });
});

describe('the cached app shell', () => {
  it('is stored with safe headers only: the decoded body must not claim the network encoding or length', async () => {
    const w = worker();
    w.fetch.mockResolvedValue(new Response('<script type="module" src="/assets/index-abc.js"></script>', {
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'br', 'content-length': '12', 'x-other': '1' },
    }));
    const install = w.dispatch('install');
    await install.settled();
    const call = w.cache.put.mock.calls.find(([url]) => url === '/index.html');
    expect(call).toBeDefined();
    const stored = call![1] as Response;
    expect(stored.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(stored.headers.get('content-encoding')).toBeNull();
    expect(stored.headers.get('content-length')).toBeNull();
    expect(await stored.text()).toContain('/assets/index-abc.js');
  });
});
