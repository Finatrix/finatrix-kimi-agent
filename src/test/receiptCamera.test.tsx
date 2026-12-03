import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  android: false,
  takePhoto: vi.fn(),
  restoredListener: null as null | ((event: unknown) => void),
  readReceiptPhoto: vi.fn(),
}));
vi.mock('@capacitor/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@capacitor/core')>()),
  registerPlugin: () => ({ takePhoto: h.takePhoto }),
}));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (_name: string, fn: (event: unknown) => void) => {
      h.restoredListener = fn;
      return { remove: async () => { h.restoredListener = null; } };
    },
  },
}));
vi.mock('../native/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/platform')>()),
  isAndroidApp: () => h.android,
}));
vi.mock('../tools/lib/import/receipt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tools/lib/import/receipt')>()),
  readReceiptPhoto: h.readReceiptPhoto,
}));

import TransactionModal, { type FlatCat } from '../tools/ui/TransactionModal';
import { listenForRestoredReceipt, RECEIPT_PENDING_KEY, takeReceiptPhoto, takeRestoredReceipt } from '../native/receiptCamera';
import { WIDGET_ADD_PATH } from '../tools/lib/widgetLinks';

const CATS: FlatCat[] = [{ k: 'groceries', l: 'Groceries', ic: 'layers', section: 'needs' }];
const JPEG = btoa('jpeg-bytes');

function renderAdd() {
  render(
    <TransactionModal
      editing={null} cats={CATS} sym="₹" defaultCat="groceries" todayKey="2026-11-24"
      onSave={vi.fn()} onClose={() => {}}
    />,
  );
}

beforeEach(() => {
  h.android = false;
  h.takePhoto.mockReset();
  h.readReceiptPhoto.mockReset().mockResolvedValue({ ok: true, reading: { amount: 120, merchant: 'Corner Shop', date: null } });
  localStorage.clear();
  takeRestoredReceipt();
});
afterEach(cleanup);

describe('receipt photo choice (m117)', () => {
  it('offers a saved photo as well as the camera, and reads either', async () => {
    renderAdd();
    expect(screen.getByLabelText('Photo of a receipt')).toHaveAttribute('capture', 'environment');
    expect(screen.getByLabelText('Saved photo of a receipt')).not.toHaveAttribute('capture');
    const library = screen.getByLabelText('Saved photo of a receipt') as HTMLInputElement;
    const click = vi.spyOn(library, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: /Choose a photo/ }));
    expect(click).toHaveBeenCalledTimes(1);
    fireEvent.change(library, { target: { files: [new File(['x'], 'bill.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(screen.getByLabelText(/^Amount/)).toHaveValue('120'));
  });
});

describe('Android receipt camera survives the app being ended (m118)', () => {
  it('saves the draft while the camera is open, then clears it', async () => {
    let finish: (value: { data?: string }) => void = () => {};
    h.takePhoto.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const photo = takeReceiptPhoto({ amount: '45', note: 'lunch' });
    expect(JSON.parse(localStorage.getItem(RECEIPT_PENDING_KEY) ?? '{}').draft).toEqual({ amount: '45', note: 'lunch' });
    finish({ data: JPEG });
    const file = await photo;
    expect(file?.type).toBe('image/jpeg');
    expect(localStorage.getItem(RECEIPT_PENDING_KEY)).toBeNull();
  });

  it('uses the plugin camera on Android and reads the photo it returns', async () => {
    h.android = true;
    h.takePhoto.mockResolvedValue({ data: JPEG, mimeType: 'image/jpeg' });
    renderAdd();
    fireEvent.click(screen.getByRole('button', { name: /Scan a receipt/ }));
    await waitFor(() => expect(h.readReceiptPhoto).toHaveBeenCalledTimes(1));
    expect(await screen.findByDisplayValue('Corner Shop')).toBeInTheDocument();
  });

  it('after a restart, reopens the add form with the half-entered expense and the photo', async () => {
    h.android = true;
    localStorage.setItem(RECEIPT_PENDING_KEY, JSON.stringify({ draft: { note: 'Team lunch', amount: '', bogus: 1 }, at: Date.now() }));
    const navigate = vi.fn();
    const stop = listenForRestoredReceipt(navigate);
    await waitFor(() => expect(h.restoredListener).not.toBeNull());
    h.restoredListener?.({ pluginId: 'FxReceiptCamera', methodName: 'takePhoto', success: true, data: { data: JPEG, mimeType: 'image/jpeg' } });
    expect(navigate).toHaveBeenCalledWith(WIDGET_ADD_PATH);
    renderAdd();
    expect(await screen.findByDisplayValue('Team lunch')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/^Amount/)).toHaveValue('120'));
    expect(localStorage.getItem(RECEIPT_PENDING_KEY)).toBeNull();
    stop();
  });

  it('ignores restored results from other plugins', async () => {
    const navigate = vi.fn();
    listenForRestoredReceipt(navigate);
    await waitFor(() => expect(h.restoredListener).not.toBeNull());
    h.restoredListener?.({ pluginId: 'FxFileExport', methodName: 'saveFile', success: true, data: { saved: true } });
    expect(navigate).not.toHaveBeenCalled();
    expect(takeRestoredReceipt()).toBeNull();
  });
});
