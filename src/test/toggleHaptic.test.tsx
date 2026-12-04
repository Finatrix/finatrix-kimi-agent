import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const native = vi.hoisted(() => ({ app: false }));
vi.mock('../native/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/platform')>()),
  isNativeApp: () => native.app,
}));
vi.mock('../lib/haptics', () => ({ haptic: vi.fn(() => true) }));

import { haptic } from '../lib/haptics';
import { Toggle } from '../tools/ui/Toggle';

afterEach(() => {
  vi.mocked(haptic).mockClear();
  native.app = false;
});

describe('Toggle haptics (polish)', () => {
  it('ticks as a switch flips in the apps', () => {
    native.app = true;
    const onChange = vi.fn();
    render(<div className="fx-tools"><Toggle checked={false} onChange={onChange} label="Daily reminders" /></div>);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Daily reminders' }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(haptic).toHaveBeenCalledWith('select');
  });

  it('stays silent on the website', () => {
    const onChange = vi.fn();
    render(<div className="fx-tools"><Toggle checked onChange={onChange} label="Daily reminders" /></div>);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Daily reminders' }));
    expect(onChange).toHaveBeenCalledWith(false);
    expect(haptic).not.toHaveBeenCalled();
  });
});
