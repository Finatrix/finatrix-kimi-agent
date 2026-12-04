import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from '../tools/ui/Toast';

function Trigger({ msg, kind }: { msg: string; kind: 'ok' | 'error' }) {
  const { notify } = useToast();
  return <button type="button" onClick={() => notify(msg, kind)}>go</button>;
}

function show(msg: string, kind: 'ok' | 'error') {
  render(<ToastProvider><Trigger msg={msg} kind={kind} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'go' }));
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('toasts', () => {
  it('keeps a confirmation for about three seconds, unchanged', () => {
    vi.useFakeTimers();
    show('Saved', 'ok');
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.queryByRole('button', { name: 'Dismiss message' })).toBeNull();
    act(() => { vi.advanceTimersByTime(3200 + 320); });
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('keeps an error for at least eight seconds', () => {
    vi.useFakeTimers();
    show('The file could not be saved.', 'error');
    expect(screen.getByRole('status')).toHaveTextContent('The file could not be saved.');
    act(() => { vi.advanceTimersByTime(8000); });
    expect(screen.getByRole('status')).toHaveClass('show');
    act(() => { vi.advanceTimersByTime(2000 + 320); });
    expect(screen.queryByText('The file could not be saved.')).toBeNull();
  });

  it('lets the reader dismiss an error', () => {
    vi.useFakeTimers();
    show('Could not share.', 'error');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    act(() => { vi.advanceTimersByTime(320); });
    expect(screen.queryByText('Could not share.')).toBeNull();
  });
});
