import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTheme } from '../context/ThemeContext';
import { CAPTCHA_WAIT_MS, captchaFrameUrl, readCaptchaMessage, turnstileSiteKey } from '../lib/captcha';

export interface CaptchaHandle {
  /**
   * The token to send with the next request, waiting briefly for a check that is
   * still running. Resolves `undefined` when there is none to give; the caller
   * sends the request anyway and the server decides. Tokens are single use, so
   * handing one out starts a fresh check.
   */
  takeToken: () => Promise<string | undefined>;
}

/** The bot check on an auth form. Renders nothing while no site key is configured. */
export default function CaptchaCheck({ ref }: { ref: Ref<CaptchaHandle> }) {
  const siteKey = turnstileSiteKey();
  return siteKey ? <CaptchaFrame ref={ref} siteKey={siteKey} /> : null;
}

function CaptchaFrame({ ref, siteKey }: { ref: Ref<CaptchaHandle>; siteKey: string }) {
  const { theme } = useTheme();
  // Turnstile's flexible widget is at least 300px wide, which the auth card
  // does not have on a phone. Null until measured, so the frame loads once.
  const [compact, setCompact] = useState<boolean | null>(null);
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (node) setCompact(node.offsetWidth > 0 && node.offsetWidth < 300);
  }, []);
  const [attempt, setAttempt] = useState(0);
  const src = compact === null ? null : captchaFrameUrl({ siteKey, theme, compact });
  // A new key replaces the frame element. Changing `src` instead would add a
  // history entry, and Back would step through old security checks.
  const frameKey = `${src}#${attempt}`;
  const [readyKey, setReadyKey] = useState('');
  const [unavailableKey, setUnavailableKey] = useState('');

  const frame = useRef<HTMLIFrameElement>(null);
  const token = useRef<string | undefined>(undefined);
  const failed = useRef(false);
  const startedAt = useRef(0);
  const waiter = useRef<((value?: string) => void) | null>(null);

  useEffect(() => {
    token.current = undefined;
    failed.current = false;
    startedAt.current = Date.now();

    function onMessage(event: MessageEvent) {
      const message = readCaptchaMessage(event, frame.current?.contentWindow);
      if (!message) return;
      if (message.type === 'ready') {
        setReadyKey(frameKey);
      } else if (message.type === 'token') {
        failed.current = false;
        if (waiter.current) {
          waiter.current(message.token);
          setAttempt((n) => n + 1);
        } else {
          token.current = message.token;
        }
      } else {
        token.current = undefined;
        if (message.type === 'expired') return;
        failed.current = true;
        if (message.type === 'unavailable') setUnavailableKey(frameKey);
        waiter.current?.(undefined);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameKey]);

  // Leaving the page must not strand a submit that is still waiting.
  useEffect(() => () => waiter.current?.(undefined), []);

  useImperativeHandle(ref, () => ({
    takeToken() {
      const held = token.current;
      if (held) {
        token.current = undefined;
        setAttempt((n) => n + 1);
        return Promise.resolve(held);
      }
      const remaining = startedAt.current + CAPTCHA_WAIT_MS - Date.now();
      if (failed.current || remaining <= 0) return Promise.resolve(undefined);
      waiter.current?.(undefined);
      return new Promise((resolve) => {
        const finish = (value?: string) => {
          clearTimeout(timer);
          waiter.current = null;
          resolve(value);
        };
        const timer = setTimeout(finish, remaining);
        waiter.current = finish;
      });
    },
  }), []);

  const height = compact ? 140 : 65;

  return (
    <div ref={measure} className="mb-5">
      <div style={{ height }}>
        {src && (
          <iframe
            key={frameKey}
            ref={frame}
            src={src}
            title="Security check"
            width="100%"
            height={height}
            // Hidden until our page answers, so an offline or blocked load
            // leaves a gap rather than the browser's error page in a box.
            style={{
              border: 0,
              colorScheme: theme,
              visibility: readyKey === frameKey ? 'visible' : 'hidden',
            }}
          />
        )}
      </div>
      {unavailableKey === frameKey && (
        <p role="status" className="mt-2 text-[13px] text-ink-3 leading-relaxed">
          The security check couldn’t load. Check your connection or content blocker, then
          reload the page.
        </p>
      )}
    </div>
  );
}
