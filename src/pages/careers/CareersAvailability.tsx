import { Link, Navigate, Outlet, useLocation } from 'react-router';
import PageShell from '../../marketing/PageShell';
import { CAREERS_LAUNCH_MESSAGE } from '../../shared/careersAvailability';
import { showCareersEntry } from '../../lib/careersEntry';
import { useCareersAccess } from '../../lib/careersAccess';
import { CAREERS_FEATURES } from '../../shared/careersFeatures';
import { PageLoading } from '../../careers/components/states';

export default function CareersAvailability() {
  const access = useCareersAccess();
  const { pathname } = useLocation();
  const page = pathname.replace(/\/+$/, '');
  if (access.open) return <Outlet />;
  // The apps offer no way into Careers before launch (`showCareersEntry`); a
  // stray link that still gets here lands on the dashboard rather than on a
  // "coming soon" page inside a store binary.
  if (!showCareersEntry()) return <Navigate to="/tools/dashboard" replace />;
  // A returning beta tester's session is still being restored: wait for it
  // rather than flash "coming soon" at them.
  if (access.pending) return <PageLoading />;
  // Features and comparisons each say something of their own while Careers is
  // closed, instead of repeating the launch notice three times over.
  if (page === '/careers/features') {
    return (
      <PageShell name="Features" crumbs={[{ name: 'Careers', path: '/careers' }]}
        heading={CAREERS_LAUNCH_MESSAGE}
        lede="Careers access and plan purchases are currently closed. This is what the workspace is built around.">
        <ul className="max-w-[68ch] divide-y divide-hairline border-y border-hairline">
          {CAREERS_FEATURES.map((f) => (
            <li key={f.section} className="py-5">
              <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{f.name}</h2>
              <p className="mt-2 text-[15px] leading-[1.7] text-ink-2">{f.what}</p>
            </li>
          ))}
        </ul>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/tools" className="fx-btn-gold rounded-full px-6 py-3">Explore free money tools</Link>
          <Link to="/careers" className="fx-btn-ghost rounded-full px-6 py-3">About Careers</Link>
        </div>
      </PageShell>
    );
  }
  if (page === '/careers/compare' || page.startsWith('/careers/compare/')) {
    return (
      <PageShell name="Comparisons" crumbs={[{ name: 'Careers', path: '/careers' }]}
        heading={CAREERS_LAUNCH_MESSAGE}
        lede="Careers access and plan purchases are currently closed, so there is nothing to compare yet.">
        <p className="max-w-[60ch] text-[16px] leading-relaxed text-ink-2">
          FinatriX Careers is not a job board. It has no employer relationships, social network or job index
          of its own. It is the layer that helps you decide what to do with listings the boards already have.
          When it opens, each comparison will say where the other product is stronger.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/careers/features" className="fx-btn-gold rounded-full px-6 py-3">See what Careers will include</Link>
          <Link to="/tools" className="fx-btn-ghost rounded-full px-6 py-3">Explore free money tools</Link>
        </div>
      </PageShell>
    );
  }
  return (
    <PageShell name="Careers" heading={CAREERS_LAUNCH_MESSAGE}
      lede="A workspace for your next career move is on its way. Careers access and plan purchases are currently closed.">
      <p className="max-w-[60ch] text-[16px] leading-relaxed text-ink-2">
        In the meantime, build your money plan with our free tools, or explore our educational career guides.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link to="/tools" className="fx-btn-gold rounded-full px-6 py-3">Explore free money tools</Link>
        <Link to="/learn" className="fx-btn-ghost rounded-full px-6 py-3">Explore the guides</Link>
      </div>
    </PageShell>
  );
}
