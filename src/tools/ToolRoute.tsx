import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { useParams } from 'react-router';
import NotFound from '../pages/NotFound';
import { useOptionalMarket } from './MarketContext';
import { useOptionalCurrency } from './CurrencyContext';
import { store } from './lib/storage';
import { trackRouteLoad } from './lib/routeLoading';
import { track } from '../lib/analytics';
import { TOOL_IDS, type ToolId } from '../shared/routes';

/**
 * The educational footer (methodology, FAQ, related tools) shown under the seven
 * PUBLIC calculators. Lazy for the same reason the tools themselves are: it is
 * below the fold on a route that has not rendered yet, and none of its content
 * belongs on the landing path.
 */
const ToolEducation = lazy(() => import('./ui/ToolEducation'));

/**
 * Registry mapping each tool id to its native React page. Every tool is a
 * first-class React route — there is no iframe and no tools-app.html in the
 * running application.
 */
/**
 * A tool page whose download the shell can see: on a slow connection the
 * header shows a loading bar while it arrives (lib/routeLoading).
 */
const page = (load: () => Promise<{ default: ComponentType }>) => lazy(trackRouteLoad(load));

const TOOL_PAGES: Record<string, ComponentType> = {
  budget: page(() => import('./pages/BudgetPage')),
  expenses: page(() => import('./pages/ExpensePage')),
  investmatch: page(() => import('./pages/InvestMatchPage')),
  parksmart: page(() => import('./pages/ParkSmartPage')),
  peercompare: page(() => import('./pages/PeerComparePage')),
  goals: page(() => import('./pages/GoalPlannerPage')),
  lifemap: page(() => import('./pages/LifeMapPage')),
  networth: page(() => import('./pages/NetWorthPage')),
  reports: page(() => import('./pages/ReportsPage')),
  calendar: page(() => import('./pages/CalendarPage')),
  subscriptions: page(() => import('./pages/SubscriptionsPage')),
  locker: page(() => import('./pages/LockerPage')),
  moneycalendar: page(() => import('./pages/MoneyCalendarPage')),
  groups: page(() => import('./pages/GroupsPage')),
  splits: page(() => import('./pages/SplitsPage')),
  settings: page(() => import('./pages/SettingsPage')),
  reference: page(() => import('./pages/ReferencePage')),
  all: page(() => import('./pages/AllToolsPage')),
};

export default function ToolRoute() {
  const marketId = useOptionalMarket()?.id ?? 'IN';
  const currency = useOptionalCurrency()?.code ?? 'INR';
  const { toolId = '' } = useParams();
  const id = toolId.toLowerCase();
  const Page = Object.hasOwn(TOOL_PAGES, id) ? TOOL_PAGES[id] : undefined;

  useEffect(() => {
    if (Page) {
      // The document title is NOT set here. `applySeo` owns the whole head for
      // every route, from one map in src/lib/seo.ts — a second copy here meant
      // two effects racing to write the same node, and the SEO title for the
      // seven public calculators lost that race on a client-side navigation.
      track('tool_view', { tool: id });
      try {
        store.set('fx_last_tool', id);
      } catch {
        /* ignore */
      }
    }
  }, [id, Page]);

  // Unknown or retired tool id: say so, as the edge already does with a 404,
  // rather than silently opening some other tool.
  if (!Page) return <NotFound />;

  // Only the seven indexable calculators get the educational footer. `/tools/
  // reports`, `/tools/calendar`, `/tools/settings` and `/tools/reference` are
  // workspace screens: they are `noindex`, have no organic role, and have no
  // methodology to explain — a "how this is calculated" block under Settings
  // would be noise, and the reference page is nothing but methodology already.
  const isPublicTool = (TOOL_IDS as readonly string[]).includes(id);

  // The page suspends into the shell's boundary (ToolsLayout), which is already
  // on screen. A navigation is a transition, so React keeps the page being
  // left in place until this one is ready. A boundary of its own here was new
  // on every switch from Home: it flashed a blank fallback and React then held
  // the page back for its fallback throttle, so the first tap on a tab took
  // ~350ms even with the code already loaded. Only the educational footer, far
  // below the fold, waits on its own. When the code is not cached and takes
  // longer than 300ms, the header shows a loading bar (lib/routeLoading).
  return (
    <>
      <Page key={`${id}:${marketId}:${currency}`} />
      {isPublicTool && (
        <Suspense fallback={null}>
          <ToolEducation toolId={id as ToolId} />
        </Suspense>
      )}
    </>
  );
}
