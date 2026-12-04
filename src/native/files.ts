import { registerPlugin } from '@capacitor/core';

/**
 * FinatriX's own file and share plugin: `ios/App/App/FileExportPlugin.swift`
 * and `android/.../FileExportPlugin.java`. `shareText` and `copyText` are used
 * where the system sheet or clipboard must be reached without a page gesture.
 */
const FileExport = registerPlugin<{
  saveFile(options: { data: string; filename: string; mimeType: string }): Promise<{ saved: boolean }>;
  shareText(options: { title: string; text: string; url: string }): Promise<{ shared: boolean }>;
  copyText(options: { text: string }): Promise<void>;
}>('FxFileExport');

/** What a person reads when a native save fails without a reason of its own. */
export const EXPORT_FAILED = 'The file could not be saved. Please try again.';

/** A display name, never a path into the app's private files. */
function safeFilename(filename: string): string {
  return filename.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')
    .trim().replace(/^\.+/, '').slice(0, 180) || 'finatrix-export';
}

/**
 * One system sheet at a time. iOS refuses a second sheet while one is open,
 * so a run of exports (Reports → Export selected) waits here for each sheet
 * to close before the next one opens. A failure never blocks the queue.
 */
let queue: Promise<unknown> = Promise.resolve();
/** A sheet that never reports back must not block every later export for the session. */
export const QUEUE_RELEASE_MS = 2 * 60 * 1000;
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  // The chain (not the caller's own promise) is released after a generous wait:
  // system sheets are modal, so a second export cannot really start while one is open.
  queue = new Promise<void>((release) => {
    const timer = setTimeout(release, QUEUE_RELEASE_MS);
    const done = () => { clearTimeout(timer); release(); };
    run.then(done, done);
  });
  return run;
}

/** A native rejection carries a message written for people; keep it, or say something plain. */
function readable(error: unknown, fallback: string): Error {
  const message = error instanceof Error ? error.message.trim() : '';
  return new Error(message && !/not implemented|unimplemented/i.test(message) ? message : fallback);
}

/**
 * Save a generated file through Android's document picker or the iOS share
 * sheet. WKWebView and Android WebView do not implement browser blob downloads.
 * Keep this lazy: web callers retain their ordinary browser download path.
 * Dismissing the native sheet is a normal outcome, represented by false.
 */
export async function saveNativeFile(blob: Blob, filename: string): Promise<boolean> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string' || !result.includes(',')) {
        reject(new Error('Could not prepare the export. Please try again.'));
        return;
      }
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('Could not read the export. Please try again.'));
    reader.onabort = () => reject(new Error('Export preparation was interrupted. Please try again.'));
    reader.readAsDataURL(blob);
  });
  const options = {
    data,
    filename: safeFilename(filename),
    mimeType: blob.type.split(';')[0] || 'application/octet-stream',
  };
  return oneAtATime(async () => {
    try {
      return (await FileExport.saveFile(options)).saved === true;
    } catch (error) {
      throw readable(error, EXPORT_FAILED);
    }
  });
}

/**
 * The iOS share sheet for a link, from the same presenter as exports. Resolves
 * false when the person closes the sheet; rejects when it could not be shown.
 */
export function shareNativeText(options: { title: string; text: string; url: string }): Promise<boolean> {
  return oneAtATime(async () => (await FileExport.shareText(options)).shared === true);
}

/** The system clipboard, which needs no page gesture (WKWebView's does). */
export async function copyNativeText(text: string): Promise<boolean> {
  try {
    await FileExport.copyText({ text });
    return true;
  } catch {
    return false;
  }
}
