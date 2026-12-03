/** Identity and paging helpers for search results. Pure: no network, no storage. */
import type { NormalizedJob } from '../types/jobs';

type KeyFields = Pick<NormalizedJob, 'source' | 'external_id' | 'apply_url' | 'company' | 'title' | 'location'>;

/**
 * Identity of a result in a list. Jobs with a blank provider id must not share one (they all
 * showed "loading" together), so fall back to what makes them distinct.
 */
export function jobListKey(job: KeyFields): string {
  const id = (job.external_id ?? '').trim()
    || (job.apply_url ?? '').trim()
    || `${job.company}|${job.title}|${job.location}`;
  return `${job.source}-${id}`;
}

/**
 * True when a later page holds nothing the earlier page did not: a server that has run out of
 * pages and answers with the last one again. Paging on from it would repeat the same jobs forever.
 */
export function isRepeatPage(previous: { job: KeyFields }[], next: { job: KeyFields }[]): boolean {
  if (!next.length || !previous.length) return false;
  const seen = new Set(previous.map((s) => jobListKey(s.job)));
  return next.every((s) => seen.has(jobListKey(s.job)));
}
