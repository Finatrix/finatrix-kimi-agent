import { useEffect } from 'react';
import { MobileTabBar } from './TabBar';
import '../tools.css';

/**
 * The tools' bottom tab bar, on a page outside the tools shell (Learn,
 * Profile) in the apps. Loaded only there: see components/AppTabBar.tsx.
 *
 * `fx-tools fx-scope` carries the shell's colour tokens without its page box.
 * The class on <html> pads the page so its last lines clear the bar.
 */
export default function OutsideTabBar() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('fx-tabbar-on');
    return () => root.classList.remove('fx-tabbar-on');
  }, []);
  return (
    <div className="fx-tools fx-scope">
      <MobileTabBar activeTool="" label="App" />
    </div>
  );
}
