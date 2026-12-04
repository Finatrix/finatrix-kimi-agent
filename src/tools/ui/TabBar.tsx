import type { ReactElement } from 'react';
import { Link } from 'react-router';
import { TOOLS } from '../../lib/tools';

/* Mobile bottom navigation (<768px) — the one navigation system on a phone.
   Five destinations, every one a real page: the dashboard, the three money
   tools people open daily, and All tools, which lists everything else and the
   display settings. It replaced a hamburger drawer plus a "More" tab that
   opened the same drawer — two menus for one job, and an overflow tab
   (Apple HIG, tab-bars.md › Best practices: avoid overflow tabs; a tab bar is
   for navigation between top-level destinations). */
const BOTTOM_NAV_TOOLS = ['budget', 'expenses', 'goals'] as const;
/** Pages that belong to the All tools tab rather than one of the other four. */
const HUB_PATHS = new Set(['all', 'settings', 'reports', 'calendar', 'moneycalendar', 'subscriptions', 'groups', 'splits', 'locker', 'reference', 'networth', 'investmatch', 'parksmart', 'peercompare', 'lifemap']);
const BOTTOM_NAV_ICONS: Record<string, ReactElement> = {
  dashboard: (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 10.5L12 3.5l8.5 7" /><path d="M5.5 9v11h13V9" /><path d="M10 20v-5.5h4V20" />
    </svg>
  ),
  budget: (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-9-9v9z" /><path d="M12 3a9 9 0 0 1 9 9h-9z" opacity="0.55" />
    </svg>
  ),
  expenses: (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-1 2z" /><path d="M9 8h6M9 12h6" />
    </svg>
  ),
  goals: (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.6" fill="currentColor" />
    </svg>
  ),
  all: (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </svg>
  ),
};

export function MobileTabBar({ activeTool, label = 'Primary' }: { activeTool: string; label?: string }) {
  const items = [
    { key: 'dashboard', label: 'Home', href: '/tools/dashboard' },
    ...BOTTOM_NAV_TOOLS.map((id) => {
      const t = TOOLS.find((x) => x.id === id)!;
      return { key: id, label: t.short, href: t.href };
    }),
    { key: 'all', label: 'Tools', href: '/tools/all' },
  ];
  return (
    <nav className="fx-mobnav md:hidden" aria-label={label} data-tour="shell-nav">
      {items.map((it) => {
        const active = it.key === 'all' ? HUB_PATHS.has(activeTool) : activeTool === it.key;
        return (
          <Link key={it.key} to={it.href} className={`fx-mobnav-item${active ? ' on' : ''}`} aria-current={active ? 'page' : undefined} data-tour={it.key === 'all' ? 'shell-all' : undefined}>
            {BOTTOM_NAV_ICONS[it.key]}
            <span>{it.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
