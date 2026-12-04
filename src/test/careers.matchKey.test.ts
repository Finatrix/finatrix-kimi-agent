/**
 * An AI match run from the job workbench must land on the search result it came from.
 * The result list keys a job by jobContentSha(job); the workbench used to hash its own text
 * (with a title/company/location header), so the result card never showed the AI score.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../lib/supabase', () => ({ supabase: {} }));

const { jobContentSha, workbenchMatchKey } = await import('../careers/services/jobsService');

const job = {
  company: 'Acme',
  title: 'Analyst',
  location: 'Pune',
  description: 'Build monthly reports.',
};

describe('workbenchMatchKey', () => {
  it('keys a job opened from the results exactly as the result list does', async () => {
    const key = await workbenchMatchKey({
      normalized: job,
      company: job.company,
      title: job.title,
      jobText: `${job.title}\n${job.company}\n${job.location}\n\n${job.description}`,
    });
    expect(key).toBe(await jobContentSha(job));
  });

  it('keeps the same job in another city apart', async () => {
    const key = await workbenchMatchKey({ normalized: job, company: job.company, title: job.title, jobText: '' });
    expect(key).not.toBe(await jobContentSha({ ...job, location: 'Delhi' }));
  });

  it('keys a pasted description by its text', async () => {
    const key = await workbenchMatchKey({ company: 'Acme', title: 'Analyst', jobText: 'Pasted text' });
    expect(key).toBe(await jobContentSha({ company: 'Acme', title: 'Analyst', description: 'Pasted text' }));
  });
});
