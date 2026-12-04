import { Suspense, lazy } from 'react';
import { useLocation } from 'react-router';
import { isNativeApp } from '../native/platform';

const OutsideTabBar = lazy(() => import('../tools/ui/OutsideTabBar'));

/** Pages outside the tools shell that the apps still treat as part of the app. */
const IN_APP = /^\/(learn(\/|$)|profile$)/;

/**
 * The bottom tab bar on Learn and Profile, in the iPhone and Android apps.
 *
 * Inside the tools the tab bar is the phone's one navigation. Learn and
 * Profile sit outside that shell, so opening either in the app dropped the
 * tab bar and it felt like leaving the app (m128). On the website these pages
 * keep the site's own header instead; the bar hides itself from 768px up.
 */
export default function AppTabBar() {
  const { pathname } = useLocation();
  if (!isNativeApp() || !IN_APP.test(pathname)) return null;
  return (
    <Suspense fallback={null}>
      <OutsideTabBar />
    </Suspense>
  );
}
