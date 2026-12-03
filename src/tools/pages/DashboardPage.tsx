import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { WorkspaceNavigator } from '../ui/WorkspaceNavigator';
import { useCurrency } from '../CurrencyContext';
import { readDashboard, type DashboardSnapshot, type Pillar } from '../lib/dashboard';
import { getUpcomingEvents } from '../lib/calendar';
import { onLocalWrite } from '../lib/storage';
import DashboardPlanning, { DashboardGuide } from '../ui/DashboardPlanning';
import { Disclosure } from '../ui/Disclosure';
import { ReminderPrompt } from '../ui/Reminders';
import { MoneyStoryEntry } from '../ui/MoneyStory';
import { monthLabel, currentMonth } from '../lib/month';
import {
  DASH_SECTIONS, getDashPrefs, toggleSection, moveSection, resetDashPrefs,
  type DashPrefs, type DashSectionId,
} from '../lib/dashboardPrefs';
import { useCareersAccess } from '../../lib/careersAccess';
import { InviteSlot } from '../../components/InlineInvite';
import { FxRatesLine } from '../ui/FxNote';

/* ─────────────────────────── motion helpers ─────────────────────────── */
function timeAgo(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/* ─────────────────────────── journey stepper ─────────────────────────── */
function Journey({ pillars, nextId }: { pillars: Pillar[]; nextId: string | null }) {
  return (
    <ol className="fx-journey" role="list">
      {pillars.map((p, i) => {
        const state = p.done ? 'done' : p.id === nextId ? 'now' : 'todo';
        return (
          <li key={p.id} className={`fx-journey-step is-${state}`}>
            <Link to={p.href} className="fx-journey-link" aria-label={`${p.label} — ${p.done ? 'done' : p.id === nextId ? 'do next' : 'not started'}: ${p.detail}`}>
              <span className="fx-journey-node" aria-hidden="true">
                {p.done ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                ) : (
                  <span className="fx-journey-num">{i + 1}</span>
                )}
              </span>
              <span className="fx-journey-label">{p.label}</span>
              <span className="fx-journey-detail">{p.detail}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

/* ─────────────────────────── small building blocks ─────────────────────────── */
function StatCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-cell" style={{ textAlign: 'left', padding: '16px 18px' }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--ink3)' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-.02em', color: 'var(--ink)', marginTop: 6, lineHeight: 1.05 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: 'var(--ink2)', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

/** Restrained monochrome allocation bar (platinum → gold), no rainbow. */
function AllocBar({ alloc }: { alloc: Array<{ label: string; pct: number }> }) {
  const shades = ['#D4AF37', '#B9932F', 'var(--ink3)', 'var(--hair)', 'var(--hair2)'];
  const top = alloc.slice(0, 5);
  return (
    <div>
      <div style={{ display: 'flex', height: 8, borderRadius: 980, overflow: 'hidden', background: 'var(--hair2)' }}>
        {top.map((a, i) => (
          <span key={a.label} style={{ width: `${a.pct}%`, background: shades[i] ?? 'var(--hair)' }} />
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 10 }}>
        {top.slice(0, 3).map((a, i) => (
          <span key={a.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ink2)' }}>
            <span style={{ width: 8, height: 8, borderRadius: 3, background: shades[i] ?? 'var(--hair)' }} />
            {a.label} · {a.pct}%
          </span>
        ))}
      </div>
    </div>
  );
}

/* ─────────────────────────── metric cards ─────────────────────────── */
function CardShell({ eyebrow, href, cta, children }: { eyebrow: string; href: string; cta: string; children: React.ReactNode }) {
  return (
    <div className="metric" style={{ padding: 20, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="ml">{eyebrow}</span>
        <Link to={href} className="fx-card-cta" aria-label={`${cta} — open tool`}>
          {cta}
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </Link>
      </div>
      <div style={{ marginTop: 12, flex: 1 }}>{children}</div>
    </div>
  );
}

function SetupCard({ eyebrow, title, desc, href, cta }: { eyebrow: string; title: string; desc: string; href: string; cta: string }) {
  return (
    <Link to={href} className="metric fx-setup-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 8, textDecoration: 'none' }}>
      <span className="ml">{eyebrow}</span>
      <div style={{ fontSize: 16, fontWeight: 650, color: 'var(--ink)', letterSpacing: '-.01em' }}>{title}</div>
      <div style={{ fontSize: 12.5, color: 'var(--ink2)', lineHeight: 1.5, flex: 1 }}>{desc}</div>
      <span className="fx-card-cta" style={{ marginTop: 2 }}>
        {cta}
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </span>
    </Link>
  );
}

/* ─────────────────────────── page ─────────────────────────── */
function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export default function DashboardPage() {
  const { cfmt, cfmtSh } = useCurrency();
  const careers = useCareersAccess();
  // Re-read whenever the tab regains focus so returning from a tool reflects new data.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onFocus = () => setTick((t) => t + 1);
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', onFocus);
    const off = onLocalWrite(key => { if (key !== 'fx_planning') onFocus(); });
    return () => { off(); window.removeEventListener('focus', onFocus); window.removeEventListener('storage', onFocus); };
  }, []);
  // `tick` is an intentional recompute trigger (focus / local writes); reference
  // it so the dependency is honoured without the linter flagging it as unused.
  const snap: DashboardSnapshot = useMemo(() => { void tick; return readDashboard(); }, [tick]);
  const upcoming = useMemo(() => { void tick; return getUpcomingEvents(new Date(), 30).slice(0, 4); }, [tick]);

  // The document title is set by `applySeo` from the route map in src/lib/seo.ts,
  // for this page as for every other. A local copy here only ever drifted.

  const [prefs, setPrefs] = useState<DashPrefs>(() => getDashPrefs());
  const [customise, setCustomise] = useState(false);

  const nextId = snap.nextAction ? snap.pillars.find((p) => p.href === snap.nextAction!.href)?.id ?? null : null;
  const updated = useMemo(
    () => new Date(snap.updatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    [snap.updatedAt],
  );

  const applyPrefs = (next: DashPrefs) => setPrefs({ ...next });

  const modules: Record<DashSectionId, ReactNode> = {
    recommended: (snap.recommendations.length > 0 || snap.recentActivity.length > 0) ? (
      <div className="fx-dash-2col" data-tour="dashboard-recommended">
        {snap.recommendations.length > 0 && (
          <section className="card" style={{ padding: '20px 22px', marginBottom: 0 }} aria-labelledby="fx-rec-title">
            <div className="panel-eyebrow" id="fx-rec-title" style={{ marginBottom: 14 }}>Recommended next</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {snap.recommendations.map((r, i) => (
                <Link key={i} to={r.href} className="fx-rec">
                  <span className="fx-rec-body">
                    <span className="fx-rec-label">{r.label}</span>
                    <span className="fx-rec-reason">{r.reason}</span>
                  </span>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </Link>
              ))}
            </div>
          </section>
        )}
        {snap.recentActivity.length > 0 && (
          <section className="card" style={{ padding: '20px 22px', marginBottom: 0 }} aria-labelledby="fx-act-title">
            <div className="panel-eyebrow" id="fx-act-title" style={{ marginBottom: 8 }}>Recent activity</div>
            <ul className="fx-act-list" role="list">
              {snap.recentActivity.map((a, i) => (
                <li key={i}>
                  <Link to={a.href} className="fx-act">
                    <span className="fx-act-dot" aria-hidden="true" />
                    <span className="fx-act-label">{a.label}</span>
                    <span className="fx-act-time">{timeAgo(a.ts)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    ) : null,
    milestones: snap.hasAnyData ? (
      <section className="card" style={{ padding: '20px 24px' }} aria-labelledby="fx-ach-title" data-tour="dashboard-milestones">
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
          <div className="panel-eyebrow" id="fx-ach-title">Milestones</div>
          <span style={{ fontSize: 12, color: 'var(--ink3)', fontVariantNumeric: 'tabular-nums' }}>
            {snap.achievements.filter((a) => a.earned).length} of {snap.achievements.length} earned
          </span>
        </div>
        <div className="fx-ach-grid">
          {snap.achievements.map((a) => (
            <div key={a.id} className={`fx-ach ${a.earned ? 'is-earned' : ''}`}>
              <span className="fx-ach-badge" aria-hidden="true">
                {a.earned ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                )}
              </span>
              <span className="fx-ach-label">{a.label}</span>
              <span className="fx-ach-desc">{a.desc}</span>
            </div>
          ))}
        </div>
      </section>
    ) : null,
    insights: snap.insights.length > 0 ? (
      <section className="card" style={{ padding: '20px 24px' }} aria-labelledby="fx-insights-title" data-tour="dashboard-insights">
        <div className="panel-eyebrow" id="fx-insights-title" style={{ marginBottom: 12 }}>Personalised insights</div>
        {snap.insights.map((ins, i) => (
          <div key={i} className={`fx-dash-insight is-${ins.tone}`}>
            <span className="fx-dash-insight-dot" aria-hidden="true" />
            <span>{ins.text}</span>
          </div>
        ))}
      </section>
    ) : null,
    upcoming: upcoming.length > 0 ? (
      <section className="card" style={{ padding: '20px 24px' }} aria-labelledby="fx-upcoming-title" data-tour="dashboard-upcoming">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div className="panel-eyebrow" id="fx-upcoming-title">Upcoming · next 30 days</div>
          <Link to="/tools/calendar" style={{ fontSize: 12, color: 'var(--accent-text)', textDecoration: 'none', fontWeight: 600 }}>Open calendar →</Link>
        </div>
        {upcoming.map((e) => (
          <Link key={e.id} to="/tools/calendar" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 0', borderTop: '1px solid var(--hair2)', textDecoration: 'none', color: 'inherit' }}>
            <span aria-hidden="true" style={{ width: 34, textAlign: 'center', flexShrink: 0 }}>
              <span style={{ display: 'block', fontSize: 15, fontWeight: 700, lineHeight: 1 }}>{Number(e.date.slice(8, 10))}</span>
              <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{new Date(e.date + 'T00:00:00').toLocaleDateString(undefined, { month: 'short' })}</span>
            </span>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: e.accent, flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.title}</span>
            {e.amount != null && <span style={{ fontSize: 13, fontWeight: 700, flexShrink: 0 }}>{cfmt(e.amount)}</span>}
          </Link>
        ))}
      </section>
    ) : null,
  };

  return (
    <div className="fx-dash" style={{ maxWidth: 1080, margin: '0 auto', padding: '18px 0 8px' }}>
      <DashStyles />

      {/* ── Hero: score + greeting + KPIs ── */}
      <section className="fx-dash-hero card" aria-labelledby="fx-dash-title" data-tour="dashboard-hero">
        <div className="fx-dash-hero-main">
          <span className="sr-only">
            {snap.healthScore == null
              ? 'Financial health score not yet calculated. Complete a tool to begin.'
              : `Financial health score: ${snap.healthScore} out of 100 — ${snap.healthLabel}. ${snap.healthBasis}`}
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="eyebrow">{monthLabel(currentMonth())}</div>
            <h1 id="fx-dash-title" style={{ fontSize: 'clamp(24px,3.4vw,32px)', fontWeight: 700, letterSpacing: '-.025em', lineHeight: 1.05, marginTop: 8, color: 'var(--ink)' }}>
              Your money, this month.
            </h1>
            <p style={{ fontSize: 15, color: 'var(--ink2)', marginTop: 8, lineHeight: 1.55, maxWidth: 440 }}>
              {snap.healthScore == null
                ? `${greeting()}. Start with your income and spending. Your dashboard will take shape as you add your records.`
                : 'Your recorded income, spending and plans in one place. Review the figures, then choose your next step.'}
            </p>
            <details className="fx-method" data-tour="dashboard-score">
              <summary>{snap.healthScore == null ? 'About the educational score' : `Educational score: ${snap.healthScore}/100 · how it works`}</summary>
              <p>
                Your score is the average of the areas you've set up — savings rate (Budget),
                spending discipline (Expenses), goal progress, and your investing plan. It rises
                or falls with the underlying inputs. Calculated on your device; this is an educational indicator, not a credit score or a full assessment of financial security.
              </p>
            </details>
          </div>
        </div>

        {snap.hasAnyData ? (
          <div className="fx-kpi-grid" role="group" aria-label="Key figures" data-tour="dashboard-kpis">
            <StatCell label={snap.budgetLinked ? 'Budgeted income' : 'Income'} value={snap.income != null ? cfmt(snap.income) : '—'} />
            {/* Track-only: the month's actual spending in place of the plan's savings rate. */}
            {snap.budgetLinked
              ? <StatCell label="Planned savings rate" value={snap.savingsRatePct != null ? `${snap.savingsRatePct}%` : '—'} sub={snap.savingsRatePct != null ? 'Based on your budget allocation' : undefined} />
              : <StatCell label="Spending" value={snap.monthlySpending != null ? cfmt(snap.monthlySpending) : '—'} sub={snap.monthlySpending != null ? 'Needs and wants, savings left out' : undefined} />}
            {/* All money out, savings included (M10), and says so. */}
            <StatCell
              label="Money out"
              value={snap.monthlySpend != null ? cfmt(snap.monthlySpend) : '—'}
              sub={snap.monthlySetAside ? `${cfmt(snap.monthlySetAside)} of it saved or invested` : undefined}
            />
            <StatCell
              label="Income less money out"
              value={snap.netCashflow != null ? cfmt(snap.netCashflow) : '—'}
              sub={snap.netCashflow != null ? 'After savings and transfers' : undefined}
            />
          </div>
        ) : (
          <div className="fx-kpi-empty" data-tour="dashboard-kpis">
            <Link to="/welcome" className="btn" style={{ textDecoration: 'none' }}>
              Set up your month
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </Link>
            {snap.nextAction && (
              <Link to={snap.nextAction.href} className="fx-card-cta" style={{ textDecoration: 'none' }}>
                or start with {snap.nextAction.label}
              </Link>
            )}
            <span style={{ fontSize: 12.5, color: 'var(--ink3)' }}>Start without an account. Sign in when you want cloud sync.</span>
          </div>
        )}
      </section>

      <InviteSlot />
      <ReminderPrompt />
      <MoneyStoryEntry />
      <WorkspaceNavigator />
      <DashboardGuide
        hasData={snap.hasAnyData}
        done={(['budget', 'expenses', 'goals'] as const).map((id) => !!snap.pillars.find((p) => p.id === id)?.done)}
      />

      {/* With nothing recorded, the sections below this point have nothing to
          show: six "open this tool" cards that repeat the checklist above and
          three planning panels that each say so. They wait until there is
          data, or one tap away, instead of being scrolled past. */}
      {snap.hasAnyData && <nav className="fx-dash-sections" aria-label="Dashboard sections">
        <a href="#monthly-review">Monthly review</a>
        <a href="#recurring-payments">Recurring payments</a>
        <a href="#emergency-fund">Emergency fund</a>
        <Link to="/tools/goals">Compare goal scenarios</Link>
      </nav>}
      <details className="card fx-dash-library" data-tour="dashboard-journey">
        <summary>Explore your finance tools · {snap.activeCount} in use</summary>
        <Journey pillars={snap.pillars} nextId={nextId} />
      </details>

      {/* ── Connected metric cards ── */}
      {snap.hasAnyData && <div className="fx-dash-grid" data-tour="dashboard-cards">
        {/* Cashflow */}
        {snap.income != null ? (
          <CardShell eyebrow="Income less money out" href="/tools/budget" cta="Budget">
            <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.02em', color: 'var(--ink)' }}>
              {snap.netCashflow != null ? cfmt(snap.netCashflow) : cfmt(snap.income)}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 4 }}>
              {snap.monthlySpend != null ? `${cfmtSh(snap.income)} ${snap.budgetLinked ? 'budgeted income' : 'income'} · ${cfmtSh(snap.monthlySpend)} money out` : 'Add expense entries to see this month’s spending'}
            </div>
            {snap.monthlySpend != null && snap.income > 0 && (
              <div style={{ display: 'flex', height: 8, borderRadius: 980, overflow: 'hidden', background: 'var(--hair2)', marginTop: 14 }}>
                <span style={{ width: `${Math.min(100, Math.round((snap.monthlySpend / snap.income) * 100))}%`, background: snap.netCashflow != null && snap.netCashflow < 0 ? 'var(--red)' : '#D4AF37' }} />
              </div>
            )}
          </CardShell>
        ) : snap.budgetLinked ? (
          <SetupCard eyebrow="Cashflow" title="Plan your budget" desc="Split income the 50/30/20 way and see exactly what’s left each month." href="/tools/budget" cta="Open Budget" />
        ) : null}

        {/* Goal */}
        {snap.goal ? (
          <CardShell eyebrow="Top goal" href="/tools/goals" cta="Goals">
            <div style={{ fontSize: 16, fontWeight: 650, color: 'var(--ink)', letterSpacing: '-.01em' }}>{snap.goal.name}</div>
            <div style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 3 }}>
              {cfmtSh(snap.goal.target)} in {snap.goal.years} yrs · {snap.goal.monthlyRange.low === snap.goal.monthlyRange.high
                ? `${cfmt(snap.goal.monthlyRange.low)}/mo`
                : `${cfmt(snap.goal.monthlyRange.low)}–${cfmt(snap.goal.monthlyRange.high)}/mo`}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ink3)', marginTop: 2 }}>
              Monthly amount depends on the return path you choose
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
              <div style={{ flex: 1, height: 8, borderRadius: 980, overflow: 'hidden', background: 'var(--hair2)' }}>
                <span style={{ display: 'block', height: '100%', width: `${snap.goal.progressPct}%`, background: '#D4AF37' }} />
              </div>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink2)', fontVariantNumeric: 'tabular-nums' }}>{snap.goal.progressPct}%</span>
            </div>
          </CardShell>
        ) : (
          <SetupCard eyebrow="Goals" title="Set a target" desc="Estimate a monthly contribution and compare different deadlines." href="/tools/goals" cta="Open Goals" />
        )}

        {/* Investments */}
        {snap.invest ? (
          <CardShell eyebrow="Investor profile" href="/tools/investmatch" cta="InvestMatch">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 650, color: 'var(--ink)' }}>{snap.invest.profile}</span>
              <span style={{ fontSize: 12, color: 'var(--ink3)' }}>· {cfmt(snap.invest.monthly)}/mo</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink2)', margin: '4px 0 14px' }}>
              Projected {cfmtSh(snap.invest.projected)} in {snap.invest.years} yrs
            </div>
            <AllocBar alloc={snap.invest.alloc} />
          </CardShell>
        ) : (
          <SetupCard eyebrow="Investing" title="Explore an allocation" desc="Answer a few questions to see an illustrative split for your risk appetite and horizon. Educational — never a recommendation to buy." href="/tools/investmatch" cta="Open InvestMatch" />
        )}

        {/* Spending breakdown */}
        {snap.topCategories.length > 0 ? (
          <CardShell eyebrow="Where it goes" href="/tools/expenses" cta="Expenses">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {snap.topCategories.map((c, i) => {
                const max = snap.topCategories[0].amount || 1;
                return (
                  <div key={c.key} style={{ display: 'grid', gridTemplateColumns: '84px 1fr auto', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--ink2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</span>
                    <span style={{ height: 7, borderRadius: 980, background: 'var(--hair2)', overflow: 'hidden', display: 'block' }}>
                      <span style={{ display: 'block', height: '100%', width: `${Math.max(6, Math.round((c.amount / max) * 100))}%`, background: i === 0 ? '#D4AF37' : 'var(--ink3)' }} />
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--ink2)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{cfmtSh(c.amount)}</span>
                  </div>
                );
              })}
            </div>
          </CardShell>
        ) : (
          <SetupCard eyebrow="Spending" title="Track expenses" desc="Log spending in seconds and watch patterns surface across the month." href="/tools/expenses" cta="Open Expenses" />
        )}

        {/* Net worth — the stock figure, where the four above are all flows. */}
        {snap.netWorth ? (
          <CardShell eyebrow="Net worth" href="/tools/networth" cta="Net Worth">
            <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.02em', color: 'var(--ink)' }}>
              {cfmt(snap.netWorth.net)}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 4 }}>
              {cfmtSh(snap.netWorth.assets)} owned · {cfmtSh(snap.netWorth.liabilities)} owed
            </div>
            {snap.netWorth.change && (
              <div
                style={{
                  fontSize: 12.5,
                  marginTop: 10,
                  color: snap.netWorth.change.abs >= 0 ? 'var(--green)' : 'var(--orange)',
                }}
              >
                {snap.netWorth.change.abs >= 0 ? '+' : '−'}
                {cfmtSh(Math.abs(snap.netWorth.change.abs))} since last month
              </div>
            )}
            {/* Balances in another currency are only as current as the rates. */}
            {snap.netWorth.converted && <FxRatesLine style={{ marginTop: 10 }} />}
          </CardShell>
        ) : (
          <SetupCard eyebrow="Net worth" title="Track what you own" desc="Record your accounts and your debts, and watch the one number that moves slowly and matters most." href="/tools/networth" cta="Open Net Worth" />
        )}

        {/* LifeMap — the long view. Last in the grid on purpose: it is the only
            card showing a projection rather than a record, and it belongs after
            the figures it is projecting from. */}
        {snap.lifemap ? (
          <CardShell eyebrow="LifeMap · projected to 60" href="/tools/lifemap" cta="LifeMap">
            <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.02em', color: 'var(--ink)' }}>
              {cfmt(snap.lifemap.projected)}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ink2)', marginTop: 4 }}>
              From age {snap.lifemap.age} on the disciplined path, before any decisions are applied
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ink3)', marginTop: 8 }}>
              {cfmtSh(snap.lifemap.gap)} separates that path from the impulsive one · a projection
              from stated assumptions, not a forecast
            </div>
          </CardShell>
        ) : (
          <SetupCard eyebrow="LifeMap" title="Simulate your whole financial life" desc="Carry today's position forward to retirement and see what a habit is worth over decades — the view a monthly budget cannot give you." href="/tools/lifemap" cta="Open LifeMap" />
        )}
      </div>}

      {/* ── Customise dashboard ── */}
      {snap.hasAnyData ? <DashboardPlanning /> : (
        <Disclosure
          showLabel="Monthly review, recurring payments and emergency fund"
          hideLabel="Hide monthly review, recurring payments and emergency fund"
        >
          <DashboardPlanning />
        </Disclosure>
      )}
      {snap.hasAnyData && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '2px 0 -4px' }}>
          <button
            type="button"
            onClick={() => setCustomise((o) => !o)}
            aria-expanded={customise}
            data-tour="dashboard-customise"
            className="fx-card-cta"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: 'var(--ink2)' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
            {customise ? 'Done' : 'Customise'}
          </button>
        </div>
      )}

      {customise && snap.hasAnyData && (
        <section className="card" style={{ padding: '18px 20px' }} aria-label="Customise dashboard">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 12 }}>
            <div className="panel-eyebrow">Customise your dashboard</div>
            <button type="button" onClick={() => applyPrefs(resetDashPrefs())} style={{ fontSize: 12, color: 'var(--accent-text)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600 }}>Reset</button>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {prefs.order.map((id, idx) => {
              const meta = DASH_SECTIONS.find((s) => s.id === id)!;
              const shown = !prefs.hidden.includes(id);
              return (
                <li key={id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 10, border: '1px solid var(--hair2)', background: 'var(--fill-03)' }}>
                  <label className="fx-checkrow" style={{ flex: 1, fontSize: 13 }}>
                    <input type="checkbox" className="fx-check" checked={shown} onChange={() => applyPrefs(toggleSection(id))} aria-label={`Show ${meta.label}`} />
                    {meta.label}
                  </label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" onClick={() => applyPrefs(moveSection(id, -1))} disabled={idx === 0} aria-label={`Move ${meta.label} up`} className="fx-dash-move">↑</button>
                    <button type="button" onClick={() => applyPrefs(moveSection(id, 1))} disabled={idx === prefs.order.length - 1} aria-label={`Move ${meta.label} down`} className="fx-dash-move">↓</button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="note" style={{ marginTop: 10, fontSize: 11.5 }}>Your layout is saved on this device. Hidden sections still appear here so you can bring them back.</p>
        </section>
      )}

      {/* ── Personalisable modules (order + visibility from user prefs) ── */}
      {prefs.order.filter((id) => !prefs.hidden.includes(id)).map((id) => (
        <Fragment key={id}>{modules[id]}</Fragment>
      ))}

      {/* ── Reports cross-link (only when there's something to export) ── */}
      {snap.hasAnyData && (
        <Link to="/tools/reports" className="fx-dash-careers" data-tour="dashboard-reports">
          <span className="fx-dash-careers-ic" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5a2 2 0 0 1 2-2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></svg>
          </span>
          <span className="fx-dash-careers-tx">Export your budget and expenses as branded <b>CSV, Excel or PDF reports</b></span>
          <svg className="fx-dash-careers-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </Link>
      )}

      {/* ── Ecosystem cross-link ── */}
      {/* The signed-in dashboard links into the WORKSPACE. `/careers` is now the
          public landing page — the right destination from the marketing site,
          the wrong one from inside the app. */}
      {/* Only while Careers is open to this account: otherwise this promised
          features ("track your resume, ATS score") behind a link that lands on
          "coming in 2027". */}
      {careers.open && (
        <Link to="/careers/dashboard" className="fx-dash-careers">
          <span className="fx-dash-careers-ic" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 12h18" /></svg>
          </span>
          <span className="fx-dash-careers-tx">Job hunting too? Track your resume, ATS score and applications in <b>FinatriX Careers</b></span>
          <svg className="fx-dash-careers-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </Link>
      )}

      {/* ── Trust footer ── */}
      <div className="fx-dash-trust" data-tour="dashboard-trust">
        <span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></svg>
          Computed privately on your device
        </span>
        <span aria-hidden="true">·</span>
        <span>Educational tools, not financial advice · <Link to="/editorial-standards" className="fx-footer-link fx-footer-inline">How we check our work</Link> · <Link to="/contact" className="fx-footer-link fx-footer-inline">Contact FinatriX</Link> · <Link to="/tools/settings" className="fx-footer-link fx-footer-inline">Privacy controls</Link></span>
        <span aria-hidden="true">·</span>
        <span>Updated {updated}</span>
      </div>
    </div>
  );
}

/* ─────────────────────────── page-scoped styles ───────────────────────────
   Uses the same tokens as the rest of .fx-tools so it themes automatically.
   Kept local to the dashboard so it never leaks into other tool pages. */
function DashStyles() {
  return (
    <style>{`
      .fx-dash-sections { display: flex; gap: 10px 24px; flex-wrap: wrap; margin: 20px 0; }
      .fx-dash-sections a { padding: 6px 0; min-height: 32px; color: var(--accent-text); text-decoration: underline; text-underline-offset: 5px; font-size: 13px; }
      @media (pointer: coarse) { .fx-dash-sections a { display: inline-flex; align-items: center; min-height: 44px; } }
      .fx-dash-library summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--ink2); min-height: 24px; }
      .fx-dash-hero { padding: 24px; display: grid; grid-template-columns: 1.15fr 1fr; gap: 26px; align-items: center; }
      .fx-dash-hero-main { display: flex; gap: 22px; align-items: center; min-width: 0; }
      .fx-kpi-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .fx-kpi-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; justify-content: center; }
      .fx-method { margin-top: 12px; }
      .fx-method > summary { font-size: 12px; color: var(--ink3); cursor: pointer; list-style: none; display: inline-flex; align-items: center; gap: 6px; user-select: none; transition: color .2s ease; }
      .fx-method > summary::-webkit-details-marker { display: none; }
      .fx-method > summary::before { content: "ⓘ"; font-size: 12px; opacity: .8; }
      @media (hover: hover) and (pointer: fine) {
      .fx-method > summary:hover { color: var(--ink2); } }
      .fx-method[open] > summary { color: var(--ink2); margin-bottom: 6px; }
      .fx-method > p { font-size: 12.5px; color: var(--ink2); line-height: 1.6; max-width: 460px; }

      .fx-journey-progress { position: relative; width: 132px; height: 6px; border-radius: 980px; background: var(--hair2); overflow: hidden; }
      .fx-journey-progress > span { position: absolute; inset: 0 auto 0 0; height: 100%; background: linear-gradient(90deg,#EAD27E,#C9A23C); border-radius: 980px; }

      .fx-journey { list-style: none; margin: 18px 0 0; padding: 0; display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; }
      .fx-journey-link { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 7px; padding: 12px 6px; border-radius: 14px; border: 1px solid transparent; text-decoration: none; transition: background .2s ease, border-color .2s ease, transform .2s var(--ease-out); position: relative; }
      @media (hover: hover) and (pointer: fine) {
      .fx-journey-link:hover { background: var(--fill-03); border-color: var(--hair2); transform: translateY(-2px); } }
      .fx-journey-node { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; border: 1.5px solid var(--hair); color: var(--ink3); background: var(--card-solid); transition: background-color .25s var(--ease-out), border-color .25s var(--ease-out), color .25s var(--ease-out); }
      .fx-journey-num { font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; }
      .fx-journey-label { font-size: 12.5px; font-weight: 600; color: var(--ink); letter-spacing: -.01em; line-height: 1.15; }
      .fx-journey-detail { font-size: 11px; color: var(--ink3); line-height: 1.3; }
      .fx-journey-step.is-done .fx-journey-node { border-color: rgba(212,175,55,.5); background: var(--gold-bg); color: var(--accent-text); }
      .fx-journey-step.is-now .fx-journey-node { border-color: var(--gold); color: var(--accent-text); box-shadow: 0 0 0 4px var(--gold-bg); }
      .fx-journey-step.is-now .fx-journey-link { background: var(--gold-bg); border-color: rgba(212,175,55,.3); }
      .fx-journey-step.is-todo .fx-journey-label { color: var(--ink2); }

      /* min-height 24px: these render 17-19px tall from their 11px uppercase
         type alone, and as standalone links (not inline in a sentence) they
         owe WCAG 2.2 (2.5.8) a 24px target. The box grows, the type does not,
         so the visual weight of the card footer is unchanged. */
      .fx-card-cta { display: inline-flex; align-items: center; gap: 4px; min-height: var(--ctl-h-sm); font-size: 13px; font-weight: 600; color: var(--ink2); text-decoration: none; transition: color var(--ctl-trans), gap var(--ctl-trans); white-space: nowrap; }
      @media (hover: hover) and (pointer: fine) {
      .fx-card-cta:hover { color: var(--accent-text); gap: 7px; } }
      .fx-setup-card { border-style: dashed !important; }
      @media (hover: hover) and (pointer: fine) {
      .fx-setup-card:hover { border-color: rgba(212,175,55,.5) !important; } }
      .fx-dash-move { width: 30px; height: 30px; border-radius: 8px; border: 1px solid var(--hair); background: var(--card); color: var(--ink2); cursor: pointer; font-size: 14px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; transition: background .15s ease, color .15s ease, border-color .15s ease; }
      @media (hover: hover) and (pointer: fine) {
      .fx-dash-move:hover:not(:disabled) { background: var(--fill-06); color: var(--ink); border-color: rgba(212,175,55,.4); } }
      .fx-dash-move:disabled { opacity: .4; cursor: not-allowed; }
      .fx-dash-move:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }

      .fx-dash-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; margin: 14px 0; }

      .fx-dash-insight { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; color: var(--ink2); line-height: 1.55; padding: 9px 0; border-top: 1px solid var(--hair2); }
      .fx-dash-insight:first-of-type { border-top: none; padding-top: 0; }
      .fx-dash-insight-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; margin-top: 6px; background: var(--gold); }
      .fx-dash-insight.is-ok .fx-dash-insight-dot { background: var(--green); }
      .fx-dash-insight.is-warn .fx-dash-insight-dot { background: var(--orange); }

      .fx-dash-trust { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; margin: 18px 0 6px; font-size: 11.5px; color: var(--ink3); }
      .fx-dash-trust > span:first-child { display: inline-flex; align-items: center; gap: 6px; }

      .fx-dash-careers { display: flex; align-items: center; gap: 12px; margin-top: 14px; padding: 14px 18px; border-radius: 16px; border: 1px solid var(--hair2); background: var(--fill-02); text-decoration: none; transition: border-color .2s ease, background .2s ease; }
      @media (hover: hover) and (pointer: fine) {
      .fx-dash-careers:hover { border-color: rgba(212,175,55,.4); background: var(--gold-bg); } }
      .fx-dash-careers-ic { flex: 0 0 auto; width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--gold-bg); border: 1px solid rgba(212,175,55,.25); color: var(--accent-text); }
      .fx-dash-careers-tx { flex: 1; font-size: 13px; color: var(--ink2); line-height: 1.45; }
      .fx-dash-careers-tx b { color: var(--ink); font-weight: 600; }
      .fx-dash-careers-arrow { flex: 0 0 auto; color: var(--ink3); transition: color .2s ease, transform .2s ease; }
      @media (hover: hover) and (pointer: fine) {
      .fx-dash-careers:hover .fx-dash-careers-arrow { color: var(--accent-text); transform: translateX(2px); } }

      .fx-dash-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 14px 0; align-items: start; }

      .fx-rec { display: flex; align-items: center; gap: 12px; padding: 13px 14px; border-radius: 14px; border: 1px solid var(--hair2); background: var(--fill-02); text-decoration: none; transition: border-color .2s ease, background .2s ease, transform .2s var(--ease-out); color: var(--ink); }
      @media (hover: hover) and (pointer: fine) {
      .fx-rec:hover { border-color: rgba(212,175,55,.4); background: var(--gold-bg); transform: translateX(2px); } }
      .fx-rec-body { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
      .fx-rec-label { font-size: 14px; font-weight: 600; letter-spacing: -.01em; color: var(--ink); }
      .fx-rec-reason { font-size: 12.5px; color: var(--ink2); line-height: 1.4; }
      .fx-rec > svg { flex: 0 0 auto; color: var(--ink3); transition: color .2s ease, transform .2s ease; }
      @media (hover: hover) and (pointer: fine) {
      .fx-rec:hover > svg { color: var(--accent-text); transform: translateX(2px); } }

      .fx-act-list { list-style: none; margin: 0; padding: 0; }
      .fx-act { display: flex; align-items: center; gap: 11px; padding: 10px 6px; text-decoration: none; border-top: 1px solid var(--hair2); }
      .fx-act-list li:first-child .fx-act { border-top: none; }
      @media (hover: hover) and (pointer: fine) {
      .fx-act:hover .fx-act-label { translate: 4px 0; } }
      .fx-act-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: var(--gold); }
      .fx-act-label { flex: 1; font-size: 14px; color: var(--ink); font-weight: 500; transition: translate .2s var(--ease-out), color .2s var(--ease-out); }
      @media (hover: hover) and (pointer: fine) {
      .fx-act:hover .fx-act-label { color: var(--accent-text); } }
      .fx-act-time { font-size: 11.5px; color: var(--ink3); font-variant-numeric: tabular-nums; white-space: nowrap; }

      .fx-ach-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; }
      .fx-ach { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 14px 6px; border-radius: 14px; border: 1px solid var(--hair2); background: var(--fill-02); transition: border-color .25s var(--ease-out), background .25s var(--ease-out); }
      .fx-ach-badge { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; border: 1px solid var(--hair); color: var(--ink3); background: var(--card-solid); }
      .fx-ach-label { font-size: 12px; font-weight: 600; color: var(--ink2); letter-spacing: -.01em; }
      .fx-ach-desc { font-size: 11px; color: var(--ink3); line-height: 1.3; }
      .fx-ach.is-earned { border-color: rgba(212,175,55,.4); background: var(--gold-bg); }
      .fx-ach.is-earned .fx-ach-badge { border-color: rgba(212,175,55,.5); background: linear-gradient(150deg,#F0D779,#C49B2E); color: #1a1400; }
      .fx-ach.is-earned .fx-ach-label { color: var(--ink); }

      @media (max-width: 860px) {
        .fx-dash-2col { grid-template-columns: 1fr; }
        .fx-ach-grid { grid-template-columns: repeat(3, 1fr); }
        .fx-dash-hero { grid-template-columns: 1fr; gap: 20px; }
        .fx-journey { grid-template-columns: repeat(4, 1fr); }
      }
      @media (max-width: 640px) {
        .fx-dash-grid { grid-template-columns: 1fr; }
        .fx-dash-hero-main { flex-direction: column; text-align: center; align-items: center; }
        .fx-dash-hero-main .eyebrow { text-align: center; }
        .fx-method > summary { justify-content: center; }
      }
      @media (max-width: 480px) {
        .fx-journey { grid-template-columns: repeat(2, 1fr); }
        .fx-kpi-grid { grid-template-columns: 1fr 1fr; }
        .fx-ach-grid { grid-template-columns: repeat(2, 1fr); }
      }
    `}</style>
  );
}
