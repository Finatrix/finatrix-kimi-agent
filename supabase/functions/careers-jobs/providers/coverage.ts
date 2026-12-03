// Which countries a country-routed provider can answer for. A provider asked
// about a country it does not serve fails, and that failure used to make every
// search there look like a lost source (2.0.1 audit m99).

/** Countries Adzuna serves (developer.adzuna.com: /v1/api/jobs/{country}/search). */
export const ADZUNA_COUNTRIES: ReadonlySet<string> = new Set([
  'at', 'au', 'be', 'br', 'ca', 'ch', 'de', 'es', 'fr', 'gb',
  'in', 'it', 'mx', 'nl', 'nz', 'pl', 'sg', 'us', 'za',
]);

/** Adzuna has one endpoint per country; anything else (the UAE) is an error. */
export function adzunaCovers(country: string): boolean {
  return ADZUNA_COUNTRIES.has((country || 'in').toLowerCase());
}
