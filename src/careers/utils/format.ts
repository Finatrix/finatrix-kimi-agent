/** Small display formatters shared by the Careers pages. */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** "3 minutes ago" style label for the activity feed. */
export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return formatDate(iso);
}

/** Score → semantic color (uses the fx design-token palette). */
export function scoreColor(score: number | null | undefined): string {
  if (score == null) return 'var(--ink3)';
  if (score >= 80) return 'var(--green)';
  if (score >= 60) return 'var(--gold)';
  if (score >= 40) return 'var(--orange)';
  return 'var(--red)';
}

export function scoreLabel(score: number | null | undefined): string {
  if (score == null) return 'Not scored';
  if (score >= 80) return 'Excellent';
  if (score >= 60) return 'Good';
  if (score >= 40) return 'Needs work';
  return 'Poor';
}

/**
 * Resume-match score → fit vocabulary, for job cards.
 *
 * Deliberately shares `scoreColor`'s thresholds (80/60/40) rather than
 * `matchBand`'s (70/40), so the word and the colour on a card can never
 * disagree — a 75% match reading "Strong fit" in gold, not "Excellent" in
 * gold. `scoreLabel` above grades a resume's own quality ("Needs work"),
 * which is the wrong register for how well a *job* suits a person.
 */
export function fitLabel(score: number | null | undefined): string {
  if (score == null) return 'Not scored';
  if (score >= 80) return 'Excellent fit';
  if (score >= 60) return 'Strong fit';
  if (score >= 40) return 'Moderate fit';
  return 'Weak fit';
}

/** Upper-cases the first letter of an AI-supplied key or value ("experience" → "Experience"). */
export function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** "1,200,000 – 1,800,000 INR", or '' when no real figure is disclosed (0 is "not given", not a salary). */
export function salaryLabel(job: { salary_min: number | null; salary_max: number | null; currency?: string | null }): string {
  const figures = [job.salary_min, job.salary_max].filter((n): n is number => typeof n === 'number' && n > 0);
  if (!figures.length) return '';
  return `${figures.map((n) => n.toLocaleString()).join(' – ')} ${job.currency ?? ''}`.trim();
}
