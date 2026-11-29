import { useEffect, useState } from 'react';
import { nativePlatform } from '../../native/platform';
import { onLocalWrite } from '../lib/storage';
import { WIDGET_LOCK_AMOUNTS_KEY, lockScreenAmountsOn, setLockScreenAmounts } from '../lib/widgetData';
import { Toggle } from './Toggle';

/** What the one switch says on each phone. Both store the same device-only choice. */
const SWITCH = {
  ios: {
    label: 'Show the amount on the Lock Screen',
    note: 'Anyone who can see your Lock Screen can see it. While this is off, the Lock Screen widget and the Apple Watch face show \u201c\u2022\u2022\u2022\u2022\u201d.',
  },
  android: {
    label: 'Show the amount on your watch face',
    note: 'Anyone who can see your watch can see it. While this is off, the Wear OS watch face and tile show \u201c\u2022\u2022\u2022\u2022\u201d.',
  },
} as const;

/**
 * The widget's one setting, which the watches follow (step 3.8): whether a
 * surface a passer-by can see may show the amount. On iPhone that is the Lock
 * Screen and the Apple Watch face; Android has no lock-screen widgets, so there
 * it covers the Wear OS watch face and tile. Off until the user turns it on
 * (decided 24 Nov 2026). A browser gets nothing.
 */
export function WidgetCard() {
  const platform = nativePlatform();
  const [on, setOn] = useState(lockScreenAmountsOn);

  useEffect(() => onLocalWrite((key) => {
    if (key === WIDGET_LOCK_AMOUNTS_KEY) setOn(lockScreenAmountsOn());
  }), []);

  if (!platform) return null;
  const { label, note } = SWITCH[platform];

  return (
    <div className="fx-widget-setting">
      <p className="note" style={{ marginBottom: 14 }}>
        {platform === 'ios'
          ? 'Touch and hold your Home Screen, tap Edit, then Add Widget, and choose FinatriX. When Hide amounts is on, the widgets hide the amount too.'
          : 'Touch and hold your home screen, tap Widgets, and choose FinatriX. When Hide amounts is on, the widget and your watch hide the amount too.'}
      </p>
      <Toggle
        checked={on}
        onChange={(next) => { setLockScreenAmounts(next); setOn(next); }}
        label={label}
        size="md"
      >
        {label}
      </Toggle>
      <p className="note" style={{ marginTop: 10 }}>{note}</p>
    </div>
  );
}
