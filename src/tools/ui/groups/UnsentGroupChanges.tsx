import { useEffect, useMemo, useState } from 'react';
import { onLocalWrite } from '../../lib/storage';
import { cfmt } from '../../lib/format';
import { monthLabel } from '../../lib/month';
import {
  GROUP_OUTBOX_KEY, groupCategoryLabel, groupErrorMessage, loadOutbox, outboxGroupId, outboxSubject, removeFromOutbox,
  unrefuseOutbox, type GroupChoice, type OutboxOp,
} from '../../lib/groups';
import { flushGroupOutbox } from '../../lib/groupsApi';
import { reportRefused } from '../../lib/useGroupExpenseAdd';
import { useOptionalToast } from '../Toast';

const UNKNOWN = groupErrorMessage(undefined);

/** Why it was refused, in words: the group's own reason when it gave one. */
function reasonFor(op: OutboxOp): string {
  const known = groupErrorMessage(op.refused?.message);
  if (known !== UNKNOWN) return known;
  return op.refused?.code === '42501' ? 'You may no longer be in this group.' : 'The group refused it.';
}

function describe(op: OutboxOp, money: (n: number) => string): string {
  switch (op.op) {
    case 'expense.add':
      return [money(op.row.amount), groupCategoryLabel(op.row.category), op.row.note].filter(Boolean).join(' · ');
    case 'expense.update':
      if (op.patch.deleted_at === undefined) return 'An edit to an expense';
      return op.patch.deleted_at ? 'Deleting an expense' : 'Putting back an expense';
    case 'settlement.add':
      return `A payment of ${money(op.row.amount)}`;
    case 'settlement.update':
      return op.patch.deleted_at ? 'Removing a payment' : 'Putting back a payment';
    default:
      return `Budget for ${monthLabel(op.rows[0]?.month ?? '')}`;
  }
}

/**
 * Group changes a group refused for good, kept on this phone so nothing the
 * person entered disappears without them choosing it. Each can be sent again
 * (after rejoining, say) or removed. Renders nothing when there are none.
 */
export function UnsentGroupChanges({ uid, groupId, groups, currency }: {
  uid: string;
  /** Only this group's, inside a group; every group's on the list. */
  groupId?: string;
  groups: readonly GroupChoice[];
  /** Fallback when the group is no longer on this phone's list. */
  currency: string;
}) {
  const { notify } = useOptionalToast();
  const [rev, setRev] = useState(0);
  useEffect(() => onLocalWrite((key) => { if (key === GROUP_OUTBOX_KEY) setRev((n) => n + 1); }), []);

  const items = useMemo(() => {
    void rev;
    const bySubject = new Map<string, OutboxOp[]>();
    for (const op of loadOutbox()) {
      if (!op.refused || op.uid !== uid || (groupId && outboxGroupId(op) !== groupId)) continue;
      const subject = outboxSubject(op);
      bySubject.set(subject, [...(bySubject.get(subject) ?? []), op]);
    }
    return [...bySubject.entries()].map(([subject, ops]) => ({ subject, first: ops[0], keys: ops.map((op) => op.key) }));
  }, [rev, uid, groupId]);

  if (items.length === 0) return null;
  const n = items.length;

  const retry = (keys: string[]) => {
    unrefuseOutbox(keys);
    void flushGroupOutbox().then((result) => reportRefused(result, notify)).catch(() => {});
  };
  const remove = (keys: string[]) => {
    removeFromOutbox(keys);
    notify('Removed from this phone.', 'ok');
  };

  return (
    <section className="card" style={{ marginBottom: 14 }} aria-labelledby="grp-unsent-h">
      <h2 id="grp-unsent-h" style={{ fontSize: 14, fontWeight: 700, margin: '0 0 4px' }}>Not shared with the group</h2>
      <p className="note" style={{ margin: 0 }}>
        {n === 1 ? 'A group refused this change, so it was' : 'A group refused these changes, so they were'} not shared.
        {n === 1 ? ' It is' : ' They are'} kept on this phone until you send {n === 1 ? 'it' : 'them'} again or remove {n === 1 ? 'it' : 'them'}.
      </p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map(({ subject, first, keys }) => {
          const group = groups.find((g) => g.id === outboxGroupId(first));
          const title = describe(first, (amount) => cfmt(amount, group?.currency ?? currency));
          const where = groupId ? '' : `${group ? group.name : 'A group you are no longer in'} · `;
          return (
            <li key={subject} className="fx-grp-row" style={{ flexWrap: 'wrap' }}>
              <span style={{ flex: '1 1 200px', minWidth: 0 }}>
                <span className="fx-grp-name">{title}</span>
                <span className="fx-grp-sub">{where}{reasonFor(first)}</span>
              </span>
              <span style={{ display: 'flex', gap: 4 }}>
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Send again: ${title}`} onClick={() => retry(keys)}>Send again</button>
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove from this phone: ${title}`} onClick={() => remove(keys)}>Remove</button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
