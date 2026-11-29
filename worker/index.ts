/**
 * FinatriX edge Worker. Three jobs, plus one small API route (`/api/fx/latest`,
 * today's exchange rates for the app; see `fxLatest.ts`):
 *
 * 1. Canonical host + HTTPS. Everything that is not `https://finatrix.co` —
 *    `www`, the retired finatrix.online / finatrix.space domains, any plain
 *    HTTP request — is 301'd here in a single hop.
 *
 * 2. Per-route SEO metadata in the SERVED HTML (see `withSeoMetadata`).
 *
 * 3. An honest HTTP status for SPA navigations:
 *      • real client routes (`/tools/budget`, `/privacy`, …)  → 200
 *      • genuinely unknown URLs (`/nope`, `/tools/not-a-tool`) → 404
 *    This replaces Cloudflare's `single-page-application` fallback, which
 *    returned 200 for every unmatched path — a soft-404 that dilutes search
 *    indexing and fools uptime monitors.
 *
 * Ordering matters, and is the reason `run_worker_first` is set in
 * wrangler.jsonc for document paths. By default the static-assets runtime
 * answers any request that matches a built file BEFORE the Worker is invoked,
 * so `https://www.finatrix.co/` was served the homepage directly and the
 * canonical redirect never ran on the single most important URL on the site —
 * while `/tools/budget`, which matches no file, redirected correctly. The
 * inconsistency is invisible in any test that only exercises deep links.
 *
 * With the Worker running first, it must hand real files back to the assets
 * runtime itself (`serveAsset` below), which keeps `public/_headers` — CSP,
 * HSTS, immutable caching — applied exactly as before. The high-volume
 * fingerprinted paths (`/assets/*`, `/fonts/*`, …) are excluded from
 * `run_worker_first`, so they still bypass the Worker entirely: they are only
 * ever requested by a document that has already been canonicalised, so
 * redirecting them would cost an invocation per asset and change nothing.
 */
import { CANONICAL_HOST, isKnownRoute, canonicalRedirect } from '../src/shared/routes';
import { topicSlugForContentPath } from '../src/shared/content';
import { loadTopicContent } from '../src/content';
import type { TopicContent } from '../src/content/types';
import {
  CANONICAL_ORIGIN,
  ROUTE_SCHEMA_ID,
  alternatesForPath,
  languageForPath,
  ogLocaleForPath,
  seoForPath,
  serialiseJsonLd,
  structuredDataForPath,
} from '../src/lib/seo';
import { crawlableBodyFor } from '../src/lib/crawlable';
import { buildLlmsTxt } from '../src/shared/llms';
import { buildAssetLinks, parseFingerprints } from '../src/shared/assetLinks';
import { buildAppleAppSiteAssociation } from '../src/shared/appleAppSite';
import { FX_FEED_PATH } from '../src/shared/fxFeed';
import { handleFxLatest } from './fxLatest';
import { SECURITY_HEADERS } from './securityHeaders';

interface Env {
  ASSETS: { fetch: (input: Request | URL | string) => Promise<Response> };
  /** Canonical production apex. Defaults to `CANONICAL_HOST` from
   *  src/shared/routes so a deploy is correct with no vars set at all; the
   *  Worker var stays as an override (set it to "" to make redirects inert,
   *  e.g. while a new domain's DNS is still propagating). */
  CANONICAL_HOST?: string;
  /** SHA-256 fingerprints of the Android app's signing certificates,
   *  comma-separated. Publishes /.well-known/assetlinks.json; unset → 404.
   *  See src/shared/assetLinks.ts. */
  ANDROID_CERT_SHA256?: string;
  /** The Apple Developer Team ID (App ID Prefix), e.g. `A1B2C3D4E5`. Publishes
   *  /.well-known/apple-app-site-association; unset → 404. Not a secret.
   *  See src/shared/appleAppSite.ts. */
  APPLE_APP_ID_PREFIX?: string;
}


/**
 * Minimal local typing for the Workers `HTMLRewriter` global.
 *
 * Declared here rather than pulled in via `@cloudflare/workers-types` on
 * purpose: this is the only Workers-specific global the file touches, and a
 * dependency whose whole job is to type one constructor is not worth the
 * install and version-drift cost. Typed as possibly-undefined because it really
 * is absent outside the Workers runtime — Vitest imports this module — and that
 * makes the guard in `withSeoMetadata` type-checked rather than defensive
 * folklore.
 */
interface RewriterElement {
  setAttribute(name: string, value: string): void;
  /** Replaces the element's children. `html: false` escapes the value as text. */
  setInnerContent(content: string, options?: { html: boolean }): void;
}
interface RewriterInstance {
  on(selector: string, handler: { element(element: RewriterElement): void }): RewriterInstance;
  transform(response: Response): Response;
}
declare const HTMLRewriter: (new () => RewriterInstance) | undefined;

/**
 * Sets one attribute on every element a selector matches. Deliberately dumb:
 * the tags it targets already exist in `index.html`, so this only ever rewrites
 * a value and never changes the document's structure — the served markup and
 * the hydrated markup stay identical, which is what keeps React from having to
 * reconcile a difference it did not create.
 *
 * Written with explicit fields rather than constructor parameter properties:
 * `erasableSyntaxOnly` is on, and parameter properties are not erasable.
 */
class SetAttribute {
  private readonly attr: string;
  private readonly value: string;

  constructor(attr: string, value: string) {
    this.attr = attr;
    this.value = value;
  }

  element(element: RewriterElement): void {
    element.setAttribute(this.attr, this.value);
  }
}

/**
 * Replaces an element's text content. Used for the two head nodes whose value
 * is their CHILDREN rather than an attribute: `<title>` and the per-route
 * JSON-LD data block.
 */
class SetText {
  private readonly value: string;
  /** JSON-LD is pre-escaped by `serialiseJsonLd`; `<title>` must be escaped here. */
  private readonly asHtml: boolean;

  constructor(value: string, asHtml = false) {
    this.value = value;
    this.asHtml = asHtml;
  }

  element(element: RewriterElement): void {
    element.setInnerContent(this.value, { html: this.asHtml });
  }
}

/** Is this a response we should be parsing as an HTML document? */
function isHtmlDocument(response: Response): boolean {
  return (response.headers.get('Content-Type') ?? '').toLowerCase().includes('text/html');
}

/**
 * Rewrite the SEO-critical metadata of the SPA shell for the route being served.
 *
 * Every client route is served the same `index.html`, whose static
 * `<link rel="canonical">` names the HOMEPAGE. `applySeo` in src/lib/seo.ts
 * corrects that after mount — but only for a client that executes JavaScript.
 * Googlebot renders and would see the corrected value; Bing, Slack/WhatsApp
 * link unfurlers, and every other consumer of the raw HTML would not, and were
 * being told that all seven calculator pages — the entire organic surface, and
 * the only URLs in sitemap.xml — canonicalise to `/`. That is an explicit
 * instruction to consolidate them, which is precisely what the client-side fix
 * was written to prevent.
 *
 * The values come from `seoForPath`, the SAME pure function the client calls,
 * so the two can never disagree; the client-side pass remains in place and is
 * now a no-op reapplication on first load, plus the only thing that updates the
 * tags on a client-side navigation (where no new document is ever served).
 *
 * `HTMLRewriter` is a Workers runtime global. Under Vitest it does not exist,
 * so this degrades to returning the response untouched rather than throwing —
 * the shell is still served, exactly as it was before this function existed.
 */
function withSeoMetadata(
  response: Response,
  pathname: string,
  copy: TopicContent | null = null,
): Response {
  if (typeof HTMLRewriter === 'undefined') return response;

  const {
    canonical, robots, title, description, socialDescription, image, imageAlt,
  } = seoForPath(pathname);
  // Mirrors applySeo: a non-indexable route points at the site root rather than
  // at itself, because a self-canonical on a noindex page is contradictory.
  const href = canonical ?? `${CANONICAL_ORIGIN}/`;
  const schema = serialiseJsonLd(structuredDataForPath(pathname, copy));

  // The body is about to change, so the validator that described the ORIGINAL
  // index.html no longer describes it. Content-Length would be plain wrong;
  // ETag would be worse — identical across routes whose bodies now differ,
  // which is exactly the input a cache needs to serve one route's HTML for
  // another. Dropping both leaves Cache-Control from _headers in charge.
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  headers.delete('ETag');

  const rewriter = new HTMLRewriter()
    // The document's own language, in the raw bytes. A crawler that does not
    // execute JavaScript reads only this, and until now it read `en-IN` on
    // every URL — including a careers library that was never India-specific.
    .on('html', new SetAttribute('lang', languageForPath(pathname).lang))
    .on('meta[property="og:locale"]', new SetAttribute('content', ogLocaleForPath(pathname)))
    .on('link[rel="canonical"]', new SetAttribute('href', href))
    .on('meta[property="og:url"]', new SetAttribute('content', href))
    .on('meta[name="robots"]', new SetAttribute('content', robots))
    // Title + description. Without these every one of the calculators
    // was served the landing page's title and description in its raw bytes, so
    // they competed with each other for one identical snippet in the SERP and
    // every WhatsApp/Slack/X unfurl of a tool link rendered the landing card.
    .on('title', new SetText(title))
    .on('meta[name="description"]', new SetAttribute('content', description))
    .on('meta[property="og:title"]', new SetAttribute('content', title))
    .on('meta[property="og:description"]', new SetAttribute('content', socialDescription))
    .on('meta[name="twitter:title"]', new SetAttribute('content', title))
    .on('meta[name="twitter:description"]', new SetAttribute('content', socialDescription))
    // The card image. Link unfurlers read the raw bytes and never execute the
    // client-side pass, so for THIS tag the Worker is not a belt-and-braces
    // duplicate of applySeo — it is the only thing that ever runs.
    .on('meta[property="og:image"]', new SetAttribute('content', image))
    .on('meta[property="og:image:alt"]', new SetAttribute('content', imageAlt))
    .on('meta[name="twitter:image"]', new SetAttribute('content', image))
    .on('meta[name="twitter:image:alt"]', new SetAttribute('content', imageAlt))
    // Per-route structured data. `html: true` because the JSON has already been
    // escaped by `serialiseJsonLd` and must not be entity-encoded a second time
    // — that would leave `&quot;` inside the block and make it unparseable.
    .on(`script#${ROUTE_SCHEMA_ID}`, new SetText(schema, true));

  // The page's own content, for every client that does not run JavaScript —
  // Bing's first pass, AI answer engines, archivers. `<noscript>` is never
  // rendered by a browser that runs scripts, so readers see no change; see
  // src/lib/crawlable.ts. Built by `crawlableBodyFor`, which escapes every
  // string itself, hence `html: true`. Private routes keep the shell's notice.
  const body = crawlableBodyFor(pathname, copy);
  if (body) rewriter.on('noscript', new SetText(body, true));

  // hreflang, pointing at THIS route's canonical rather than the shell's
  // homepage default. Like the canonical tag above, these are consumed by
  // crawlers reading the served bytes, so the Worker is not a duplicate of the
  // client pass here — for a non-JS consumer it is the only pass.
  for (const alternate of alternatesForPath(pathname)) {
    rewriter.on(
      `link[rel="alternate"][hreflang="${alternate.hreflang}"]`,
      new SetAttribute('href', alternate.href),
    );
  }

  return rewriter.transform(new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  }));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const canonicalHost = env.CANONICAL_HOST ?? CANONICAL_HOST;

    // Liveness probe first — must answer 200 on ANY host, even mid-cutover, so
    // uptime monitors work regardless of domain state.
    if (url.pathname === '/healthz') {
      return new Response(JSON.stringify({ status: 'ok', host: url.host, ts: Date.now() }), {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    }

    // App deep-link verification, for both stores. Answered BEFORE the
    // canonical-host redirect: each platform checks every host the app claims
    // (finatrix.co AND www.finatrix.co) separately and neither follows
    // redirects, so a 301 here would silently fail verification for www.
    //
    // Both are served as `application/json` with no charset. Apple is strict
    // about the content type and, unlike Android, caches the answer in its own
    // CDN and reads it at INSTALL time — so a wrong answer here outlives the
    // deploy that fixes it. Neither file is published at all until its
    // identifier is configured: a 404 is a state somebody can notice, while a
    // file naming the wrong app looks healthy until a real link fails on a real
    // device. See src/shared/assetLinks.ts and src/shared/appleAppSite.ts.
    const deepLinkFile =
      url.pathname === '/.well-known/assetlinks.json'
        ? buildAssetLinks(parseFingerprints(env.ANDROID_CERT_SHA256))
        : url.pathname === '/.well-known/apple-app-site-association'
          ? buildAppleAppSiteAssociation(env.APPLE_APP_ID_PREFIX)
          : undefined;
    if (deepLinkFile !== undefined) {
      if (deepLinkFile === null) {
        return new Response('Not found', { status: 404, headers: { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' } });
      }
      return new Response(JSON.stringify(deepLinkFile), {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    // Canonical host + HTTPS enforcement: 301 www / legacy domains / plain HTTP
    // → https://<canonical>. Preserves path + query so link equity and deep
    // links survive the hop.
    const redirect = canonicalRedirect(
      url.host,
      url.pathname + url.search,
      canonicalHost,
      url.protocol,
    );
    if (redirect) {
      return new Response(null, {
        status: 301,
        headers: {
          ...SECURITY_HEADERS,
          Location: redirect,
          // A permanent redirect is cacheable, but keep it short enough that a
          // mistake is recoverable within a day rather than a browser lifetime.
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    // The web share target (manifest `share_target`). The service worker
    // answers this POST on the device and the shared images never get here.
    // Reaching the Worker means no service worker was running, so the images
    // are gone: say so on the screen that would have shown them.
    if (url.pathname === '/share-target') {
      return new Response(null, {
        status: 303,
        headers: { ...SECURITY_HEADERS, Location: '/tools/expenses?share=failed', 'Cache-Control': 'no-store' },
      });
    }

    // Today's exchange rates for the app. See worker/fxLatest.ts.
    if (url.pathname === FX_FEED_PATH) return handleFxLatest(request);

    // A plain-text map of the site for AI answer engines — the llms.txt
    // convention — generated from the same registries as sitemap.xml, so the
    // two can never describe different sites.
    if (url.pathname === '/llms.txt') {
      return new Response(buildLlmsTxt(), {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    // Because the Worker now runs BEFORE the assets runtime on document paths,
    // it has to hand real files back to it. `not_found_handling: "none"` makes
    // the binding answer 404 for anything that is not a built file, which is
    // exactly the signal needed to tell "this is /robots.txt" apart from "this
    // is a client route". Returning the asset response untouched is what keeps
    // public/_headers (CSP, HSTS, immutable caching) intact.
    /**
     * The knowledge layer's editorial chunk for this URL, if it needs one.
     *
     * Resolved through the SAME `LOADERS` map the browser uses, rather than a
     * second list of module paths for the edge — one registry, two bundlers. In
     * the browser this is real code-splitting; the Workers build inlines the
     * dynamic imports into one module, so at the edge it is a memory lookup
     * after the first request.
     *
     * This is what puts `FAQPage`, `DefinedTermSet` and the article `abstract`
     * into the SERVED bytes, for the consumers that never run JavaScript: link
     * unfurlers, Bing, and most AI answer engines. See `structuredDataForPath`.
     */
    const topicSlug = topicSlugForContentPath(url.pathname);
    const copy = topicSlug ? await loadTopicContent(topicSlug) : null;

    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) {
      // `/` and `/index.html` match a built file, so they are served from here
      // rather than by the SPA branch below — they need the same per-route
      // metadata treatment. Everything else (robots.txt, sitemap.xml, images)
      // is not an HTML document and is handed back byte-for-byte, which is what
      // keeps its _headers content-type and immutable caching intact.
      // The bot-check frame is a bare document of its own, not the app shell:
      // route metadata and structured data have no business in it.
      return asset.status === 200 && isHtmlDocument(asset) && url.pathname !== '/turnstile-frame'
        ? withSeoMetadata(asset, url.pathname, copy)
        : asset;
    }

    const known = isKnownRoute(url.pathname);

    // No file matched: this is an SPA navigation. Serve the shell with a status
    // that tells the truth about whether the route exists, and with the
    // canonical/og:url/robots of the route actually requested rather than
    // index.html's homepage defaults.
    const shell = await env.ASSETS.fetch(new URL('/index.html', url.origin));
    return withSeoMetadata(
      new Response(shell.body, {
        status: known ? 200 : 404,
        statusText: known ? 'OK' : 'Not Found',
        headers: new Headers(shell.headers),
      }),
      url.pathname,
      copy,
    );
  },
};
