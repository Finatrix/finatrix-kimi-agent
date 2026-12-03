import { beforeEach, describe, expect, it, vi } from 'vitest';

const { saveFile, shareText, copyText } = vi.hoisted(() => ({
  saveFile: vi.fn<(options: unknown) => Promise<{ saved: boolean }>>(async () => ({ saved: true })),
  shareText: vi.fn<(options: unknown) => Promise<{ shared: boolean }>>(async () => ({ shared: true })),
  copyText: vi.fn<(options: unknown) => Promise<void>>(async () => undefined),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({ saveFile, shareText, copyText }) }));

import { EXPORT_FAILED, QUEUE_RELEASE_MS, copyNativeText, saveNativeFile, shareNativeText } from '../native/files';

describe('native file export', () => {
  beforeEach(() => saveFile.mockClear());

  it('preserves binary PDF bytes and provides a filename and media type to the system picker', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 0xff, 0x80]);
    await expect(saveNativeFile(new Blob([bytes], { type: 'application/pdf' }), 'budget.pdf')).resolves.toBe(true);
    const options = saveFile.mock.calls[0] as unknown as [{ data: string; filename: string; mimeType: string }];
    expect(options[0].filename).toBe('budget.pdf');
    expect(options[0].mimeType).toBe('application/pdf');
    expect(Uint8Array.from(atob(options[0].data), (c) => c.charCodeAt(0))).toEqual(bytes);
  });

  it('uses a filename rather than allowing a user-supplied label to become a path', async () => {
    await saveNativeFile(new Blob(['income'], { type: 'text/csv;charset=utf-8' }), '../private/export.csv');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ filename: '_private_export.csv', mimeType: 'text/csv' }));
  });

  it('supplies safe defaults for files without a type or a usable name', async () => {
    await saveNativeFile(new Blob(['{}']), '..');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ filename: 'finatrix-export', mimeType: 'application/octet-stream' }));
  });

  it('treats dismissing the sheet as a cancellation, not a failure', async () => {
    saveFile.mockResolvedValueOnce({ saved: false });
    await expect(saveNativeFile(new Blob(['{}']), 'backup.json')).resolves.toBe(false);
  });

  it('propagates native save errors so the export control can offer a retry', async () => {
    saveFile.mockRejectedValueOnce(new Error('Disk full'));
    await expect(saveNativeFile(new Blob(['{}']), 'backup.json')).rejects.toThrow('Disk full');
  });

  it('opens one sheet at a time: a second export waits for the first sheet to close', async () => {
    let close: (value: { saved: boolean }) => void = () => {};
    saveFile.mockImplementationOnce(() => new Promise((resolve) => { close = resolve; }));
    const first = saveNativeFile(new Blob(['a']), 'budget.csv');
    const second = saveNativeFile(new Blob(['b']), 'expenses.csv');
    await vi.waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(saveFile).toHaveBeenCalledTimes(1);
    close({ saved: true });
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(saveFile).toHaveBeenCalledTimes(2);
    expect(saveFile.mock.calls[1][0]).toEqual(expect.objectContaining({ filename: 'expenses.csv' }));
  });

  it('keeps the queue moving after a failed export', async () => {
    saveFile.mockRejectedValueOnce(new Error('The save sheet could not open. Please try again.'));
    const failed = saveNativeFile(new Blob(['a']), 'a.csv');
    const next = saveNativeFile(new Blob(['b']), 'b.csv');
    await expect(failed).rejects.toThrow('The save sheet could not open. Please try again.');
    await expect(next).resolves.toBe(true);
  });

  it('replaces an empty or technical rejection with a plain message', async () => {
    saveFile.mockRejectedValueOnce(new Error('"FxFileExport" plugin is not implemented on ios'));
    await expect(saveNativeFile(new Blob(['a']), 'a.csv')).rejects.toThrow(EXPORT_FAILED);
    saveFile.mockRejectedValueOnce(new Error(''));
    await expect(saveNativeFile(new Blob(['a']), 'a.csv')).rejects.toThrow(EXPORT_FAILED);
  });

  it('shares a link through the same queue and reports a closed sheet as not shared', async () => {
    shareText.mockResolvedValueOnce({ shared: false });
    await expect(shareNativeText({ title: 't', text: 'x', url: 'https://finatrix.co' })).resolves.toBe(false);
    expect(shareText).toHaveBeenCalledWith({ title: 't', text: 'x', url: 'https://finatrix.co' });
  });

  it('copies through the system clipboard and reports a refusal as false', async () => {
    await expect(copyNativeText('hello')).resolves.toBe(true);
    copyText.mockRejectedValueOnce(new Error('no'));
    await expect(copyNativeText('hello')).resolves.toBe(false);
  });
});

describe('export queue', () => {
  it('releases the chain after a sheet that never settles, without settling that caller', async () => {
    vi.useFakeTimers();
    try {
      saveFile.mockReset();
      saveFile.mockImplementationOnce(() => new Promise(() => undefined));
      saveFile.mockResolvedValue({ saved: true });
      let stuckSettled = false;
      void saveNativeFile(new Blob(['a']), 'a.csv').then(() => { stuckSettled = true; }, () => { stuckSettled = true; });
      await vi.advanceTimersByTimeAsync(1000);
      let next = false;
      void saveNativeFile(new Blob(['b']), 'b.csv').then(() => { next = true; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(next).toBe(false);
      await vi.advanceTimersByTimeAsync(QUEUE_RELEASE_MS);
      expect(next).toBe(true);
      expect(stuckSettled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
