// What a group notification says. Pure: claim_group_push decides who hears
// what, this turns one phone's events into one notification.
//
// A phone whose owner hasn't allowed details gets no names, no amounts and not
// even the group's name (a family's name is a name). The database already
// leaves those out for such a phone; this ignores them too, so neither layer
// alone can put them on a lock screen.

export type PushKind = 'expense' | 'split' | 'settlement' | 'goal';

export interface PushEvent {
  group_id: string;
  kind: PushKind;
  group_name?: string;
  emoji?: string;
  currency?: string;
  actor?: string;
  /** As Postgres prints it, e.g. "1200.00". Shown, never calculated with. */
  amount?: string;
  from_name?: string;
  to_name?: string;
  goal_name?: string;
  saver?: string;
}

export interface PushText {
  title: string;
  body: string;
  /** The screen a tap opens; the app accepts no other shape (src/lib/groupPushLinks.ts). */
  href: string;
  /** Set when everything in it is about one group, so the phone can group them. */
  groupId: string | null;
}

const APP_TITLE = 'FinatriX';

const PRIVATE_LINE: Record<PushKind, string> = {
  expense: 'New expense in one of your groups.',
  split: 'New split in one of your groups.',
  settlement: 'A payment was recorded in one of your groups.',
  goal: 'Savings were added to a group goal.',
};

function money(amount: string | undefined, currency: string | undefined): string {
  const value = Number(amount);
  if (!amount || !Number.isFinite(value)) return 'an amount';
  const code = currency ?? 'INR';
  try {
    return new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en', {
      style: 'currency',
      currency: code,
      // Whole amounts without ".00"; anything else to the paisa.
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${code} ${amount}`;
  }
}

/** A member who has left has no name any more. */
const who = (name: string | undefined) => name || 'Someone';

function detailLine(event: PushEvent): string {
  const sum = money(event.amount, event.currency);
  switch (event.kind) {
    case 'expense':
      return `${who(event.actor)} added ${sum}.`;
    case 'split':
      return `${who(event.actor)} split ${sum}.`;
    case 'settlement':
      return `${who(event.from_name)} paid ${who(event.to_name)} ${sum}.`;
    case 'goal':
      return `${who(event.saver)} added ${sum} to ${event.goal_name || 'a goal'}.`;
  }
}

/** One notification for everything waiting for one phone. `events` is oldest first and never empty. */
export function composePush(events: readonly PushEvent[], showDetails: boolean): PushText {
  const latest = events[events.length - 1]!;
  const oneGroup = events.every((e) => e.group_id === latest.group_id);
  const groupId = oneGroup ? latest.group_id : null;
  const href = groupId ? `/tools/groups?g=${encodeURIComponent(groupId)}` : '/tools/groups';
  const many = events.length > 1;
  const where = oneGroup ? 'one of your groups' : 'your groups';

  if (!showDetails) {
    const body = many ? `${events.length} new updates in ${where}.` : (PRIVATE_LINE[latest.kind] ?? 'New group activity.');
    return { title: APP_TITLE, body, href, groupId };
  }
  const title = oneGroup && latest.group_name
    ? [latest.emoji, latest.group_name].filter(Boolean).join(' ')
    : APP_TITLE;
  let body = detailLine(latest);
  if (many) {
    body = oneGroup
      ? `${events.length} new updates. Latest: ${body}`
      : `${events.length} new updates in your groups.`;
  }
  return { title, body, href, groupId };
}
