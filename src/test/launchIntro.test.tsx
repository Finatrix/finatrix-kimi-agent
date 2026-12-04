import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const { native, lockOn } = vi.hoisted(() => ({ native: { v: true }, lockOn: { v: false } }));
vi.mock('../native/platform', () => ({ isNativeApp: () => native.v }));
vi.mock('../native/appLock/setting', () => ({ isAppLockOn: () => lockOn.v }));

import LaunchIntro from '../native/LaunchIntro';
import { INTRO_FADE_MS, INTRO_MAX_MS, INTRO_MIN_MS, scheduleIntroEnd, shouldPlayIntro } from '../native/introTiming';

function setReducedMotion(on: boolean) {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes('reduce'), addEventListener() {}, removeEventListener() {} })) as never;
}

beforeEach(() => {
  vi.useFakeTimers();
  native.v = true;
  lockOn.v = false;
  setReducedMotion(false);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('shouldPlayIntro', () => {
  it('plays on a cold start of the app', () => expect(shouldPlayIntro()).toBe(true));
  it('never plays on the website', () => {
    native.v = false;
    expect(shouldPlayIntro()).toBe(false);
  });
  it('is skipped under reduced motion', () => {
    setReducedMotion(true);
    expect(shouldPlayIntro()).toBe(false);
  });
  it('is skipped when the app lock is on', () => {
    lockOn.v = true;
    expect(shouldPlayIntro()).toBe(false);
  });
  it('is skipped when launched in the background', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(shouldPlayIntro()).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('scheduleIntroEnd', () => {
  const clock = () => {
    const t0 = Date.now();
    return { now: () => Date.now() - t0, startedAt: 0 };
  };

  it('ends at the minimum when the app is already ready, never later', () => {
    const end = vi.fn();
    scheduleIntroEnd(end, { ...clock(), ready: () => true });
    vi.advanceTimersByTime(INTRO_MIN_MS - 1);
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('ends within a poll of readiness when the app is ready later', () => {
    const end = vi.fn();
    let ready = false;
    scheduleIntroEnd(end, { ...clock(), ready: () => ready });
    vi.advanceTimersByTime(1500);
    expect(end).not.toHaveBeenCalled();
    ready = true;
    vi.advanceTimersByTime(50);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('is capped when the app never becomes ready', () => {
    const end = vi.fn();
    scheduleIntroEnd(end, { ...clock(), ready: () => false });
    vi.advanceTimersByTime(INTRO_MAX_MS);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('skip ends at once, once', () => {
    const end = vi.fn();
    const s = scheduleIntroEnd(end, { ...clock(), ready: () => false });
    s.skip();
    s.skip();
    vi.advanceTimersByTime(5000);
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe('LaunchIntro', () => {
  it('is decorative, fades out by the cap and is then removed', () => {
    const { container } = render(<LaunchIntro />);
    const el = container.querySelector('.fx-intro');
    expect(el?.getAttribute('aria-hidden')).toBe('true');
    act(() => void vi.advanceTimersByTime(INTRO_MAX_MS));
    expect(container.querySelector('.fx-intro')?.hasAttribute('data-leaving')).toBe(true);
    act(() => void vi.advanceTimersByTime(INTRO_FADE_MS));
    expect(container.querySelector('.fx-intro')).toBeNull();
  });

  it('a tap skips it', () => {
    const { container } = render(<LaunchIntro />);
    act(() => {
      container.querySelector('.fx-intro')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('.fx-intro')?.hasAttribute('data-leaving')).toBe(true);
  });

  it('renders nothing when skipped', () => {
    lockOn.v = true;
    const { container } = render(<LaunchIntro />);
    expect(container.querySelector('.fx-intro')).toBeNull();
  });
});
