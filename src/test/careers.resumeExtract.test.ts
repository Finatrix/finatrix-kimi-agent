/** m96 (watermarked scans) and m97 (failed upload leaves a blank card). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { pdf, ocr, svc } = vi.hoisted(() => ({
  pdf: { extractPdfText: vi.fn(), renderPdfPages: vi.fn() },
  ocr: { ocrImages: vi.fn() },
  svc: {
    createResume: vi.fn(), discardEmptyResume: vi.fn(), nextVersionNumber: vi.fn(),
    insertVersion: vi.fn(), uploadResumeFile: vi.fn(),
  },
}));
vi.mock('../careers/parser/pdf', () => pdf);
vi.mock('../careers/parser/ocr', () => ocr);
vi.mock('../lib/pdfCompatibility', () => ({ pdfCompatibilityMessage: () => '' }));
vi.mock('../careers/services/resumes', () => ({
  createResume: svc.createResume, discardEmptyResume: svc.discardEmptyResume,
  findVersionBySha: vi.fn().mockResolvedValue(null), insertVersion: svc.insertVersion,
  nextVersionNumber: svc.nextVersionNumber, saveNormalizedEntities: vi.fn(), updateResume: vi.fn(), updateVersion: vi.fn(),
}));
vi.mock('../careers/services/storage', () => ({
  buildStoragePath: () => 'p/x.pdf', downloadResumeFile: vi.fn(), uploadResumeFile: svc.uploadResumeFile,
}));
vi.mock('../careers/services/analytics', () => ({ trackEvent: vi.fn() }));

import { extractResumeText } from '../careers/parser/extract';
import { runPipeline } from '../careers/services/pipeline';
import type { CareersSettings } from '../careers/types';

const pdfFile = () => new File([new TextEncoder().encode('%PDF-1.4 body')], 'cv.pdf', { type: 'application/pdf' });
const WATERMARK = Array(12).fill('CONFIDENTIAL do not copy Acme').join(' ');
const REAL = Array.from({ length: 60 }, (_, i) => `skill${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} experience`).join(' ');

beforeEach(() => { vi.clearAllMocks(); });

describe('m96: watermark-only text layer', () => {
  it('reads the page images when OCR is on', async () => {
    pdf.extractPdfText.mockResolvedValue({ text: WATERMARK, pages: 2 });
    pdf.renderPdfPages.mockResolvedValue([]);
    ocr.ocrImages.mockResolvedValue(REAL);
    const out = await extractResumeText(pdfFile(), { ocrEnabled: true });
    expect(out.method).toBe('ocr');
  });
  it('keeps the text layer when OCR is off or does no better', async () => {
    pdf.extractPdfText.mockResolvedValue({ text: WATERMARK, pages: 2 });
    expect((await extractResumeText(pdfFile(), { ocrEnabled: false })).method).toBe('pdf-text');
    pdf.renderPdfPages.mockResolvedValue([]);
    ocr.ocrImages.mockResolvedValue('');
    expect((await extractResumeText(pdfFile(), { ocrEnabled: true })).method).toBe('pdf-text');
  });
  it('does not OCR a normal text PDF', async () => {
    pdf.extractPdfText.mockResolvedValue({ text: REAL, pages: 1 });
    const out = await extractResumeText(pdfFile(), { ocrEnabled: true });
    expect(out.method).toBe('pdf-text');
    expect(ocr.ocrImages).not.toHaveBeenCalled();
  });
});

describe('m97: failed upload', () => {
  const input = (resumeId?: string) => ({
    userId: 'u', file: pdfFile(), resumeId, settings: {} as CareersSettings, onProgress: vi.fn(),
  });
  it('removes the blank resume it created', async () => {
    svc.createResume.mockResolvedValue({ id: 'r1' });
    svc.nextVersionNumber.mockResolvedValue(1);
    svc.uploadResumeFile.mockRejectedValue(new Error('storage down'));
    await expect(runPipeline(input())).rejects.toBeTruthy();
    expect(svc.discardEmptyResume).toHaveBeenCalledWith('u', 'r1');
  });
  it('leaves an existing resume alone', async () => {
    svc.nextVersionNumber.mockResolvedValue(2);
    svc.uploadResumeFile.mockRejectedValue(new Error('storage down'));
    await expect(runPipeline(input('existing'))).rejects.toBeTruthy();
    expect(svc.discardEmptyResume).not.toHaveBeenCalled();
  });
});
