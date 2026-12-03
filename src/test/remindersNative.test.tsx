import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { alwaysOn, DEFAULT_REMINDER_PREFS, planReminders, REMINDER_KEY } from '../tools/lib/reminders';

const h = vi.hoisted(() => ({ permission: 'prompt', answer: 'granted', request: vi.fn(), schedule: vi.fn() }));

vi.mock('../native/platform', () => ({ isNativeApp: () => true }));
vi.mock('../native/reminders', () => ({
  reminderPermission: async () => h.permission,
  requestReminderPermission: async () => { h.request(); h.permission = h.answer; return h.answer; },
  scheduleReminders: h.schedule,
}));

import { RemindersCard, ReminderPrompt } from '../tools/ui/Reminders';
import { syncReminders } from '../tools/lib/reminderSync';

describe('notifications in the native apps', () => {
  beforeEach(() => {
    localStorage.clear();
    h.permission = 'prompt';
    h.answer = 'granted';
    h.request.mockClear();
    h.schedule.mockReset().mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it('alwaysOn ignores every saved opt-out and keeps the times', () => {
    const prefs = alwaysOn({ ...DEFAULT_REMINDER_PREFS, enabled: false, morning: false, midday: false, daily: false, hour: 21 });
    expect(prefs).toMatchObject({ enabled: true, morning: true, midday: true, daily: true, weekly: true, upcoming: true, hour: 21 });
    expect(planReminders(new Date(2026, 9, 7, 5), prefs, { expenses: [], upcoming: [], overspent: false }).length).toBeGreaterThan(0);
  });

  it('never raises the system prompt on launch, and schedules nothing until it is a yes (m109)', async () => {
    await syncReminders(new Date(2026, 9, 7, 5));
    expect(h.request).not.toHaveBeenCalled();
    expect(h.schedule.mock.calls[0][0]).toEqual([]);
    h.permission = 'granted';
    localStorage.setItem(REMINDER_KEY, JSON.stringify({ enabled: false, morning: false }));
    await syncReminders(new Date(2026, 9, 7, 5));
    expect(h.schedule.mock.calls[1][0].length).toBeGreaterThan(0);
  });

  it('asks only from a tap on "Turn on reminders" (m109)', async () => {
    render(<ReminderPrompt />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on reminders' }));
    await vi.waitFor(() => expect(h.request).toHaveBeenCalledTimes(1));
    expect(JSON.parse(localStorage.getItem(REMINDER_KEY) ?? '{}').enabled).toBe(true);
  });

  it('after a "no", explains where to allow notifications instead of going quiet (m110)', async () => {
    h.answer = 'denied';
    render(<RemindersCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on reminders' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Apps › FinatriX › Notifications');
    cleanup();
    render(<><RemindersCard /><ReminderPrompt /></>);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Notifications are off for FinatriX/);
    expect(screen.queryByRole('button', { name: 'Turn on reminders' })).toBeNull();
  });

  it('does not schedule into a blocked permission and does not re-prompt', async () => {
    h.permission = 'denied';
    await syncReminders(new Date(2026, 9, 7, 5));
    expect(h.request).not.toHaveBeenCalled();
    expect(h.schedule.mock.calls[0][0]).toEqual([]);
  });

  it('offers no switch or checkbox to turn them off once allowed', async () => {
    h.permission = 'granted';
    const { container } = render(<><RemindersCard /><ReminderPrompt /></>);
    await screen.findByText('Reminders are on.');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.queryByText(/Not now/)).toBeNull();
    expect(container.textContent).not.toMatch(/switch off/i);
  });
});
