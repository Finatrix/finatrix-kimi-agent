/**
 * Careers 2.0.1 fixes (M29-M34, m89-m106): one focused test per defect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, cleanup } from '@testing-library/react';
import type { ApplicationRow, JobSearchParams, NormalizedJob } from '../careers/types/jobs';
import { DEFAULT_SEARCH_PARAMS } from '../careers/types/jobs';

const { state, dbCalls, native, bridgeOpen, authState, careersSvc } = vi.hoisted(() => ({
  state: { historyFails: false },
  dbCalls: [] as { table: string; op: string; payload?: unknown }[],
  native: { on: false },
  bridgeOpen: vi.fn(),
  authState: { user: { id: 'A' } as { id: string } | null },
  careersSvc: { getOrCreateProfile: vi.fn(), listResumes: vi.fn() },
}));

// A chainable supabase stand-in that records writes. `rows` answers selects.
vi.mock('../lib/supabase', () => {
  const make = (table: string) => {
    const q: Record<string, unknown> = {};
    const chain = () => q;
    let op = 'select';
    let payload: unknown;
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'range']) q[m] = chain;
    q.insert = (p: unknown) => { op = 'insert'; payload = p; dbCalls.push({ table, op, payload }); if (table === 'application_history' && state.historyFails) op = 'fail'; return q; };
    q.update = (p: unknown) => { op = 'update'; payload = p; dbCalls.push({ table, op, payload }); return q; };
    q.single = () => Promise.resolve({ data: { id: 'row-1', ...(payload as object) }, error: null });
    q.maybeSingle = () => Promise.resolve({ data: null, error: null });
    q.then = (res: (v: unknown) => unknown) => {
      if (op === 'fail') return Promise.resolve({ data: null, error: { message: 'history down' } }).then(res);
      return Promise.resolve({ data: [], error: null }).then(res);
    };
    return q;
  };
  return { supabase: { from: make } };
});

vi.mock('../native/platform', () => ({ isNativeApp: () => native.on }));
vi.mock('../native/bridge', () => ({ openInAppBrowser: bridgeOpen }));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: authState.user, loading: false }),
}));
vi.mock('../careers/services/careerProfile', async (orig) => ({
  ...(await orig<typeof import('../careers/services/careerProfile')>()),
  getOrCreateProfile: careersSvc.getOrCreateProfile,
}));
vi.mock('../careers/services/resumes', async (orig) => ({
  ...(await orig<typeof import('../careers/services/resumes')>()),
  listResumes: careersSvc.listResumes,
}));

import { externalHref, openExternal } from '../careers/utils/externalLink';
import { verdictForKey } from '../careers/queue/shortcuts';
import { isStuckProcessing } from '../careers/utils/stuck';
import { parseScoreInput } from '../careers/utils/score';
import { isRepeatPage, jobListKey } from '../careers/search/paging';
import { salaryLabel } from '../careers/utils/format';
import { clearSearchCache, runSearchPipeline, type ProviderFetcher } from '../careers/search/pipeline';
import { computeApplicationStats, moveStage } from '../careers/services/applications';
import { jobContentSha, openJob, saveJob } from '../careers/services/jobsService';
import { sniffKind, validateResumeFile } from '../careers/parser/validate';
import { CareersProvider, useCareers } from '../careers/context/CareersContext';

function job(over: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    source: 'jsearch', via: 'x', external_id: 'j1', company: 'Acme', title: 'Risk Analyst',
    description: 'Manage credit risk models and reporting.', salary_min: null, salary_max: null,
    currency: 'INR', location: 'Mumbai', country: 'IN', work_mode: '', employment_type: 'fulltime',
    apply_url: 'https://example.com/a', posted_at: new Date().toISOString(), closes_at: null, industry: '',
    ...over,
  };
}

beforeEach(() => { dbCalls.length = 0; state.historyFails = false; native.on = false; clearSearchCache(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('m90 m91 m92: external links', () => {
  it('adds https to a bare host and refuses other schemes', () => {
    expect(externalHref('acme.com/careers')).toBe('https://acme.com/careers');
    expect(externalHref('  www.acme.com ')).toBe('https://www.acme.com/');
    expect(externalHref('//acme.com/x')).toBe('https://acme.com/x');
    expect(externalHref('acme.com:8080/x')).toBe('https://acme.com:8080/x');
    expect(externalHref('http://acme.com')).toBe('http://acme.com/');
    expect(externalHref('javascript:alert(1)')).toBe('');
    expect(externalHref('mailto:a@b.com')).toBe('');
    expect(externalHref('data:text/html,x')).toBe('');
    expect(externalHref('ftp://acme.com')).toBe('');
    expect(externalHref('Website')).toBe('');
    expect(externalHref('')).toBe('');
    expect(externalHref(undefined)).toBe('');
  });
});

describe('M29: opening the apply page', () => {
  it('uses the native in-app browser in the phone apps', async () => {
    native.on = true;
    bridgeOpen.mockResolvedValue(undefined);
    const open = vi.spyOn(window, 'open');
    expect(await openExternal('https://acme.com/apply')).toBe(true);
    expect(bridgeOpen).toHaveBeenCalledWith('https://acme.com/apply');
    expect(open).not.toHaveBeenCalled();
  });
  it('reports failure when the native browser fails or the link is bad', async () => {
    native.on = true;
    bridgeOpen.mockRejectedValue(new Error('no'));
    expect(await openExternal('https://acme.com/apply')).toBe(false);
    expect(await openExternal('javascript:1')).toBe(false);
  });
  it('reports a blocked popup on the web', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(await openExternal('https://acme.com')).toBe(false);
  });
});

describe('m100 m101: keyboard shortcuts', () => {
  const press = (key: string, target: Element | null, extra = {}) =>
    verdictForKey({ key, target, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra }, true);
  it('fires on the page, not on a focused control', () => {
    expect(press('ArrowRight', document.body)).toBe('applied');
    expect(press('s', document.body)).toBe('skipped');
    const b = document.createElement('button'); document.body.appendChild(b);
    expect(press('ArrowRight', b)).toBeNull();
    const span = document.createElement('span'); b.appendChild(span);
    expect(press('ArrowRight', span)).toBeNull();
    const a = document.createElement('a'); a.href = '/x';
    expect(press('s', a)).toBeNull();
  });
  it('is off when switched off', () => {
    expect(verdictForKey({ key: 's', target: document.body, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, false)).toBeNull();
  });
});

describe('M30: stuck resume', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  it('is stuck only when processing for a long time', () => {
    expect(isStuckProcessing({ status: 'processing', updated_at: '2026-12-03T11:00:00Z' }, now)).toBe(true);
    expect(isStuckProcessing({ status: 'processing', updated_at: '2026-12-03T11:58:00Z' }, now)).toBe(false);
    expect(isStuckProcessing({ status: 'failed', updated_at: '2026-12-03T10:00:00Z' }, now)).toBe(false);
    expect(isStuckProcessing({ status: 'processing', updated_at: 'bad' }, now)).toBe(false);
  });
});

describe('M31 M33: search pipeline', () => {
  const run = (jobs: NormalizedJob[], extra: Record<string, unknown> = {}, params: Partial<JobSearchParams> = {}) => {
    const fetcher: ProviderFetcher = vi.fn(async () => ({ jobs, status: { jsearch: 'ok' }, page: 0, ...extra }));
    const p = { ...DEFAULT_SEARCH_PARAMS, query: 'risk analyst', country: 'in', ...params };
    return { fetcher, go: () => runSearchPipeline(p, null, fetcher) };
  };
  it('never caches an empty answer', async () => {
    const { fetcher, go } = run([]);
    await go(); await go();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('never caches a partial answer, and flags it', async () => {
    const { fetcher, go } = run([job()], { status: { jsearch: 'ok', adzuna: 'error' } });
    expect((await go()).quality.partial).toBe(true);
    await go();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const flagged = run([job()], { incomplete: true });
    expect((await flagged.go()).quality.partial).toBe(true);
  });
  it('still caches a complete answer', async () => {
    const { fetcher, go } = run([job()]);
    await go(); await go();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('compares salaries only in the filter currency and counts the rest', async () => {
    const { go } = run(
      [
        job({ external_id: 'in-low', title: 'Risk Analyst', salary_min: 300_000, salary_max: 400_000, currency: 'INR' }),
        job({ external_id: 'in-ok', company: 'Beta', title: 'Risk Analyst', salary_min: 2_000_000, salary_max: 2_400_000, currency: 'INR' }),
        job({ external_id: 'us', company: 'Gamma', title: 'Risk Analyst', salary_min: 90_000, salary_max: 120_000, currency: 'USD' }),
      ],
      {},
      { salaryMin: 1_000_000 },
    );
    const out = await go();
    const ids = out.jobs.map((s) => s.job.external_id).sort();
    expect(ids).toEqual(['in-ok', 'us']);       // the $ job is not dropped as "90,000 < 1,000,000"
    expect(out.quality.salaryUnchecked).toBe(1);
    expect(out.rejected.map((r) => r.job.external_id)).toEqual(['in-low']);
  });
});

describe('m98: salary label', () => {
  it('shows no stray 0', () => {
    expect(salaryLabel({ salary_min: 0, salary_max: 0, currency: 'INR' })).toBe('');
    expect(salaryLabel({ salary_min: 0, salary_max: 1200, currency: 'INR' })).toBe('1,200 INR');
    expect(salaryLabel({ salary_min: 1000, salary_max: 2000, currency: 'USD' })).toBe('1,000 – 2,000 USD');
  });
});

describe('m93 m102: paging and keys', () => {
  it('detects a page that only repeats the last one', () => {
    const a = { job: job({ external_id: '1' }) }, b = { job: job({ external_id: '2' }) }, c = { job: job({ external_id: '3' }) };
    expect(isRepeatPage([a, b], [a, b])).toBe(true);
    expect(isRepeatPage([a, b], [b, c])).toBe(false);
    expect(isRepeatPage([a], [])).toBe(false);
  });
  it('gives blank-id jobs different keys', () => {
    const x = job({ external_id: '', apply_url: 'https://e.com/1' });
    const y = job({ external_id: '', apply_url: 'https://e.com/2' });
    expect(jobListKey(x)).not.toBe(jobListKey(y));
  });
});

describe('m106: score input', () => {
  it('keeps the old score on bad input and on blank', () => {
    expect(parseScoreInput('abc', 70)).toEqual({ ok: false });
    expect(parseScoreInput('150', 70)).toEqual({ ok: false });
    expect(parseScoreInput('-3', 70)).toEqual({ ok: false });
    expect(parseScoreInput('', 70)).toEqual({ ok: true, score: 70 });
    expect(parseScoreInput(' 82,5 ', 70)).toEqual({ ok: true, score: 82.5 });
  });
});

describe('M34 m89: saving and opening jobs', () => {
  it('opening a job does not save it; saving does', async () => {
    await openJob('u', job());
    await saveJob('u', job());
    const inserts = dbCalls.filter((c) => c.table === 'jobs' && c.op === 'insert');
    expect((inserts[0].payload as { is_saved: boolean }).is_saved).toBe(false);
    expect((inserts[1].payload as { is_saved: boolean }).is_saved).toBe(true);
  });
  it('treats the same job in two cities as two jobs', async () => {
    const a = await jobContentSha(job({ location: 'Mumbai' }));
    const b = await jobContentSha(job({ location: 'Pune' }));
    expect(a).not.toBe(b);
    // Without a location it is still the original fingerprint.
    expect(await jobContentSha({ company: 'Acme', title: 'T', description: 'd' }))
      .toBe(await jobContentSha({ company: 'Acme', title: 'T', description: 'd', location: '' }));
  });
});

describe('m95: PDF header', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  it('accepts junk before %PDF within the first 1024 bytes', async () => {
    expect(sniffKind(bytes('\n\n  junk %PDF-1.7'))).toBe('pdf');
    const f = new File([bytes('﻿\r\n%PDF-1.4\n...')], 'cv.pdf', { type: 'application/pdf' });
    await expect(validateResumeFile(f)).resolves.toEqual({ kind: 'pdf', extension: 'pdf' });
  });
  it('still rejects a file with no header, and does not let %PDF inside a zip win', () => {
    expect(sniffKind(bytes('hello world'))).toBeNull();
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...bytes('%PDF')]);
    expect(sniffKind(zip)).toBe('docx');
  });
});

describe('m103 m104: applications', () => {
  const app = (over: Partial<ApplicationRow>): ApplicationRow => ({
    id: Math.random().toString(36).slice(2), user_id: 'u', job_id: null, company_id: null, contact_id: null,
    resume_version_id: null, cover_letter_id: null, company_name: 'Acme', job_title: 'Analyst', department: '',
    salary_text: '', employment_type: '', location: '', work_mode: '', visa_sponsorship: '', source: '', job_url: '',
    stage: 'saved', priority: 'medium', tags: [], notes: '', match_score: null, ats_score: null, applied_at: null,
    closes_at: null, interview_at: null, offer_expires_at: null, next_action_at: null, archived: false,
    created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-01T00:00:00Z', ...over,
  });
  it('does not count archived-but-never-applied jobs as applied', () => {
    const stats = computeApplicationStats([
      app({ stage: 'archived', archived: true }),
      app({ stage: 'archived', archived: true, applied_at: '2026-06-02T00:00:00Z' }),
      app({ stage: 'applied', applied_at: '2026-06-02T00:00:00Z' }),
    ]);
    expect(stats.applied).toBe(2);
  });
  it('a failed history save does not fail a stage change that happened', async () => {
    state.historyFails = true;
    const moved = await moveStage('u', app({ stage: 'saved' }), 'applied');
    expect(moved.stage).toBe('applied');
  });
});

describe('m105: switching accounts', () => {
  it('never shows the previous account\'s data', async () => {
    const seen: string[] = [];
    let release: (() => void) | undefined;
    careersSvc.getOrCreateProfile.mockImplementation(async (id: string) => {
      if (id === 'B') await new Promise<void>((r) => { release = r; });
      return { user_id: id, job_title: `title-${id}`, settings: {} };
    });
    careersSvc.listResumes.mockResolvedValue([]);
    function Probe() {
      const { profile, loading } = useCareers();
      seen.push(`${loading ? 'L' : '-'}:${profile?.user_id ?? 'none'}`);
      return <p>{profile?.user_id ?? 'none'}</p>;
    }
    authState.user = { id: 'A' };
    const ui = () => <CareersProvider><Probe /></CareersProvider>;
    const { rerender } = render(ui());
    await screen.findByText('A');
    seen.length = 0;
    authState.user = { id: 'B' };
    rerender(ui());
    expect(seen.some((s) => s.endsWith(':A'))).toBe(false);
    await act(async () => { release?.(); });
    await screen.findByText('B');
    await waitFor(() => expect(seen.at(-1)).toBe('-:B'));
  });
});
