import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { reportError } from '../lib/errorReporting';
import { isChunkLoadError, reloadIfBuildIsStale } from '../lib/chunkRecovery';

interface Props {
  children: ReactNode;
  /**
   * `app` (the default) is the last resort at the root: it replaces the whole
   * screen. `page` wraps one route's content inside a layout, so a crash there
   * keeps the app bar, the tab bar and the way out, and says so in place (m126).
   */
  scope?: 'app' | 'page';
  /** A page boundary clears itself when this changes (pass the pathname). */
  resetKey?: string;
}
interface State {
  hasError: boolean;
  /**
   * Set when the error was a part of the app failing to load rather than a bug
   * in a page. `checking` while it is being established whether a newer build
   * explains it (nothing is shown: the page may be about to reload); `failed`
   * once it is known that a reload will not help.
   */
  chunk: 'none' | 'checking' | 'failed';
}

/**
 * Catches render-time errors anywhere in the tree and shows a graceful fallback
 * instead of a blank white screen. Saved data is unaffected.
 *
 * A chunk that failed to load is handled apart from a real crash (see
 * lib/chunkRecovery.ts). It is not a glitch on our end and "go to the home
 * page" is the wrong cure: the page reloads itself where it stands when a
 * newer build is the reason, and otherwise says what actually happened —
 * usually no connection — and offers to try the same page again.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, chunk: 'none' };

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, chunk: isChunkLoadError(error) ? 'checking' : 'none' };
  }

  componentDidUpdate(prev: Props) {
    // Moving to another page leaves the crashed one behind.
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) this.setState({ hasError: false, chunk: 'none' });
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Log for debugging (dev console only).
    console.error('Unhandled UI error:', error, info);
    // Privacy-first telemetry: error TYPE + route only, never message/stack.
    reportError(isChunkLoadError(error) ? 'ChunkLoadError' : error.name, 'boundary');
    // Reload onto the newer build if there is one. If there is not, a reload
    // would change nothing, so say what happened instead.
    if (isChunkLoadError(error)) {
      void reloadIfBuildIsStale().then((reloading) => {
        if (!reloading) this.setState({ chunk: 'failed' });
      });
    }
  }

  private handleReload = () => {
    this.setState({ hasError: false, chunk: 'none' });
    window.location.assign('/');
  };

  /** Try the page the user was actually on, rather than sending them home. */
  private handleRetryHere = () => {
    window.location.reload();
  };

  /** A page boundary: render the page again, in place. */
  private handleRetryPage = () => {
    this.setState({ hasError: false, chunk: 'none' });
  };

  render() {
    // Finding out whether a newer build explains it, or already reloading onto
    // one: show nothing rather than flash an error at someone who did nothing
    // wrong and whose page may be about to be replaced.
    if (this.state.hasError && this.state.chunk === 'checking') return null;
    if (this.state.hasError && this.props.scope === 'page') return this.renderPageFallback();
    if (this.state.hasError && this.state.chunk === 'failed') {
      return (
        <div role="alert" aria-live="assertive" className="relative min-h-[100dvh] overflow-hidden bg-surface-base text-ink flex flex-col items-center justify-center px-6 text-center">
          <span className="relative font-mono text-[11px] uppercase tracking-[0.18em] text-accent-text mb-4">
            Couldn&rsquo;t load
          </span>
          <h1 className="relative text-[32px] sm:text-[44px] font-medium tracking-[-0.02em] leading-tight">
            This page didn&rsquo;t finish loading
          </h1>
          <p className="relative mt-4 max-w-[440px] text-[15px] text-ink-2 leading-relaxed">
            Part of FinatriX could not be downloaded. That usually means the connection dropped. Your saved data is safe. Check your connection and try again.
          </p>
          <button
            type="button"
            onClick={this.handleRetryHere}
            className="relative mt-8 text-[14px] text-[#0A0A0A] bg-[#D4AF37] hover:bg-[#F1C40F] px-5 py-3 rounded-full transition-colors font-medium"
          >
            Try again
          </button>
        </div>
      );
    }
    if (this.state.hasError) {
      return (
        <div role="alert" aria-live="assertive" className="relative min-h-[100dvh] overflow-hidden bg-surface-base text-ink flex flex-col items-center justify-center px-6 text-center">
          <div className="pointer-events-none absolute left-1/2 top-1/2 h-[55vh] w-[55vh] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[120px] opacity-[0.16]" style={{ background: 'radial-gradient(circle, #E6C766 0%, #9c7a26 40%, transparent 70%)' }} />
          <span className="relative font-mono text-[11px] uppercase tracking-[0.18em] text-accent-text mb-4">
            Something broke
          </span>
          <h1 className="relative text-[32px] sm:text-[44px] font-medium tracking-[-0.02em] leading-tight">
            A small glitch on our end
          </h1>
          <p className="relative mt-4 max-w-[440px] text-[15px] text-ink-2 leading-relaxed">
            The page hit an unexpected error. Your saved data is safe. Try reloading.
          </p>
          <button
            onClick={this.handleReload}
            className="relative mt-8 text-[14px] text-[#0A0A0A] bg-[#D4AF37] hover:bg-[#F1C40F] px-5 py-3 rounded-full transition-colors font-medium"
          >
            Reload FinatriX
          </button>
        </div>
      );
    }
    return this.props.children;
  }

  /** In the page's own space; the layout around it (app bar, tabs) stays usable. */
  private renderPageFallback() {
    const chunk = this.state.chunk === 'failed';
    return (
      <section role="alert" aria-live="assertive" className="mx-auto max-w-[480px] px-4 py-14 text-center text-ink">
        <h1 className="text-[22px] font-medium tracking-[-0.01em] leading-snug">
          {chunk ? 'This page didn\u2019t finish loading' : 'This page hit a problem'}
        </h1>
        <p className="mt-3 text-[15px] text-ink-2 leading-relaxed">
          {chunk
            ? 'That usually means the connection dropped. Your saved data is safe. Check your connection and try again.'
            : 'Your saved data is safe. Try the page again, or use the menu to go somewhere else.'}
        </p>
        <button
          type="button"
          onClick={chunk ? this.handleRetryHere : this.handleRetryPage}
          className="mt-6 min-h-[44px] text-[14px] text-[#0A0A0A] bg-[#D4AF37] hover:bg-[#F1C40F] px-5 py-3 rounded-full transition-colors font-medium"
        >
          Try again
        </button>
      </section>
    );
  }
}

/**
 * A page-level boundary for a router outlet: a crash in one page is caught
 * there, and going to another page clears it.
 */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary scope="page" resetKey={pathname}>{children}</ErrorBoundary>;
}
