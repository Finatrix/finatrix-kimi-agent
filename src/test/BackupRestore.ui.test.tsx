import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BackupRestore } from '../tools/ui/BackupRestore';
import { backupDocument } from '../tools/lib/settings';

/** M24 in the page: choose a file, see what changes, confirm, undo. */

function choose(text: string) {
  const input = screen.getByTestId('fx-restore-file');
  fireEvent.change(input, { target: { files: [new File([text], 'finatrix-backup.json', { type: 'application/json' })] } });
}

function seed() {
  localStorage.setItem('fx_currency', 'INR');
  localStorage.setItem('fx_goals', JSON.stringify({ 'gp-name': 'House' }));
  localStorage.setItem('fx_expenses', JSON.stringify([{ id: 'e1', amount: 1000, category: 'food', date: '2026-11-01' }]));
}

describe('Restore from backup (M24)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('previews, restores on confirm, then undoes', async () => {
    seed();
    const text = JSON.stringify(backupDocument());
    localStorage.setItem('fx_currency', 'USD');
    localStorage.setItem('fx_goals', JSON.stringify({ 'gp-name': 'Car' }));
    const onRestored = vi.fn();
    render(<BackupRestore signedIn onRestored={onRestored} />);

    choose(text);
    const dialog = await screen.findByRole('dialog', { name: 'Restore this backup?' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    expect(dialog).toHaveTextContent('Currency');
    expect(dialog).toHaveTextContent('USD now, INR in the backup');
    expect(dialog).toHaveTextContent('Goals');
    expect(dialog).not.toHaveTextContent('Expenses'); // unchanged
    expect(dialog).toHaveTextContent('your other devices get the restored data too');
    expect(localStorage.getItem('fx_currency')).toBe('USD');

    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('fx_currency')).toBe('INR');
    expect(JSON.parse(localStorage.getItem('fx_goals')!)['gp-name']).toBe('House');
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Backup restored.');

    fireEvent.click(screen.getByRole('button', { name: 'Undo restore' }));
    expect(localStorage.getItem('fx_currency')).toBe('USD');
    expect(JSON.parse(localStorage.getItem('fx_goals')!)['gp-name']).toBe('Car');
    expect(screen.queryByRole('button', { name: 'Undo restore' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Restore undone.');
  });

  it('Cancel and Escape change nothing', async () => {
    seed();
    const text = JSON.stringify(backupDocument());
    localStorage.setItem('fx_currency', 'USD');
    render(<BackupRestore signedIn={false} onRestored={() => {}} />);
    choose(text);
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    choose(text);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(localStorage.getItem('fx_currency')).toBe('USD');
    expect(screen.queryByRole('button', { name: 'Undo restore' })).toBeNull();
  });

  it('shows why a bad file was refused, and opens nothing', async () => {
    seed();
    render(<BackupRestore signedIn={false} onRestored={() => {}} />);
    choose('{"app":"FinatriX","kind":"backup","version":1,"exportedAt":"2026-11-05T12:00:00.000Z","data":{"fx_evil":1}}');
    expect(await screen.findByRole('alert')).toHaveTextContent('does not recognise');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('fx_currency')).toBe('INR');
  });

  it('says so when the backup matches what is saved', async () => {
    seed();
    render(<BackupRestore signedIn={false} onRestored={() => {}} />);
    choose(JSON.stringify(backupDocument()));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('There is nothing to restore.');
    expect(screen.queryByRole('button', { name: 'Restore backup' })).toBeNull();
  });
});
