/**
 * The market registry: which markets exist, which one a user is in, and how
 * that answer is remembered.
 *
 * WHY DETECTION IS A DEFAULT AND NEVER A DECISION
 * -----------------------------------------------
 * The browser can tell us a locale and a time zone. Neither is a statement about
 * whose tax rules apply to someone: a laptop bought in India keeps `en-IN` after
 * its owner moves to Dubai, a VPN moves the time zone, and a UK citizen working
 * in New York genuinely has one foot in each. So detection only ever supplies
 * the FIRST value of a setting the user owns outright — once chosen, the stored
 * answer always wins and is never re-derived.
 *
 * The market is stored separately from the display currency on purpose. They
 * seed each other and then go their own way: picking a market suggests its
 * currency, but someone can compare against UK benchmarks while reading totals
 * in rupees, and overwriting their currency choice because they changed market
 * would be the product deciding it knows better.
 */

import { store } from '../storage';
import { IN_MARKET } from './in';
import { US_MARKET } from './us';
import { GB_MARKET } from './gb';
import { AE_MARKET } from './ae';
import { AU_MARKET, SG_MARKET, CN_MARKET } from './asiaPacific';
import { MARKET_IDS, DEFAULT_MARKET, MARKET_KEY, isMarketId, type MarketId, type MarketPack } from './types';

export type { MarketId, MarketPack } from './types';
// Re-exported from `types.ts`, which is the pack-free half of this registry —
// see the note there. Every existing importer keeps working unchanged.
export { MARKET_IDS, MARKET_KEY, DEFAULT_MARKET, isMarketId } from './types';

export const MARKETS: Readonly<Record<MarketId, MarketPack>> = {
  IN: IN_MARKET,
  US: US_MARKET,
  GB: GB_MARKET,
  AE: AE_MARKET,
  AU: AU_MARKET,
  SG: SG_MARKET,
  CN: CN_MARKET,
};

/** In display order. India first — it is the default and the largest audience. */
export const MARKET_LIST: readonly MarketPack[] = MARKET_IDS.map((id) => MARKETS[id]);

export function marketFor(id: unknown): MarketPack {
  return isMarketId(id) ? MARKETS[id] : MARKETS[DEFAULT_MARKET];
}

/**
 * Region → market, for the markets that have a pack.
 *
 * Deliberately not a guess for everyone else: someone in Germany is better
 * served by an honest "we do not have Germany yet, here is India's data and it
 * says so" than by being silently shown UK instruments because the UK is
 * geographically closer. Unmapped regions fall through to the default and the
 * settings screen invites them to choose.
 */
const REGION_TO_MARKET: Readonly<Record<string, MarketId>> = {
  IN: 'IN',
  US: 'US',
  GB: 'GB', UK: 'GB',
  AE: 'AE', AU: 'AU', SG: 'SG', CN: 'CN',
};

/** Time zones that identify a market unambiguously. */
const ZONE_TO_MARKET: Readonly<Record<string, MarketId>> = {
  'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN',
  'Asia/Dubai': 'AE',
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU',
  'Australia/Perth': 'AU', 'Australia/Adelaide': 'AU', 'Australia/Darwin': 'AU',
  'Australia/Hobart': 'AU', 'Australia/Lord_Howe': 'AU', 'Australia/Broken_Hill': 'AU',
  'Asia/Singapore': 'SG', 'Asia/Shanghai': 'CN', 'Asia/Urumqi': 'CN',
  'Europe/London': 'GB',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US',
  'America/Los_Angeles': 'US', 'America/Phoenix': 'US', 'America/Anchorage': 'US',
  'Pacific/Honolulu': 'US', 'America/Detroit': 'US',
};

/**
 * English locales whose region names a spelling, not a country of residence.
 *
 * "English (United States)" is the factory default on most Android phones sold
 * worldwide, and "English (United Kingdom)" is the usual pick for British
 * spelling. Read as a country, an Indian phone left on either was shown US or
 * UK rules beside rupee amounts. So these two only decide when the time zone
 * names no market; any other region (en-IN, hi-IN, en-AE, en-AU…) is trusted.
 */
const SPELLING_LOCALES: ReadonlySet<string> = new Set(['en-US', 'en-GB']);

/** What the device says about where it is. Injected so detection is testable. */
export interface DeviceRegionHints {
  /** Preferred languages, most preferred first (`navigator.languages`). */
  languages: readonly (string | undefined)[];
  /** The IANA time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`). */
  timeZone?: string;
}

function browserHints(): DeviceRegionHints {
  let languages: readonly (string | undefined)[] = [];
  let timeZone: string | undefined;
  try {
    if (typeof navigator !== 'undefined') {
      languages = navigator.languages?.length ? navigator.languages : [navigator.language];
    }
  } catch { /* no languages */ }
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch { /* no time zone */ }
  return { languages, timeZone };
}

/**
 * Best guess at the user's market from the device, or null when nothing points
 * anywhere. Never consults storage — `loadMarket` does that, and keeping the two
 * apart is what makes this testable.
 *
 * Order: a device region that names a country (`en-IN`, `hi-IN`), then the
 * time zone (`Asia/Kolkata` → India), then a spelling-only English region
 * (`en-US`, `en-GB`). The guess is one market, so its rules and its currency
 * always belong to the same country.
 */
export function detectMarket(hints: DeviceRegionHints = browserHints()): MarketId | null {
  let spellingGuess: MarketId | null = null;

  // 1. A region subtag in the device's languages ("en-IN" → IN).
  for (const tag of hints.languages) {
    if (!tag) continue;
    let locale: Intl.Locale;
    try {
      locale = new Intl.Locale(tag);
    } catch {
      continue;
    }
    const region = locale.region?.toUpperCase();
    const market = region ? REGION_TO_MARKET[region] : undefined;
    if (!market) continue;
    if (SPELLING_LOCALES.has(`${locale.language}-${region}`)) {
      spellingGuess ??= market;
      continue;
    }
    return market;
  }

  // 2. The IANA time zone, which survives a language set to plain "en" or to
  //    the phone's default "English (United States)".
  const zoneMarket = hints.timeZone ? ZONE_TO_MARKET[hints.timeZone] : undefined;
  if (zoneMarket) return zoneMarket;

  // 3. A spelling-only region, when nothing better was found.
  return spellingGuess;
}

/** What the user actually chose, or null if they never have. */
export function loadMarketChoice(): MarketId | null {
  const stored = store.raw(MARKET_KEY);
  return isMarketId(stored) ? stored : null;
}

/**
 * The market in force: the stored choice, else a detected one, else India.
 * Detection is not persisted — a guess that writes itself to storage is
 * indistinguishable from a decision the user made.
 */
export function loadMarket(): MarketId {
  return loadMarketChoice() ?? detectMarket() ?? DEFAULT_MARKET;
}

export function saveMarket(id: MarketId): void {
  if (isMarketId(id)) store.set(MARKET_KEY, id);
}
