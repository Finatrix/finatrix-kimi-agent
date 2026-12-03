/**
 * Extraction orchestrator: file in, clean text out.
 *
 * Routing: PDF → text layer first, OCR only when the text layer is missing
 * or trivially small (never OCR a normal PDF). DOCX → mammoth. Legacy DOC →
 * binary run scan (or mammoth when it is secretly OOXML). Format modules are
 * loaded dynamically so pdfjs/mammoth/tesseract stay out of the main bundle.
 */

import type { ExtractionResult } from '../types';
import { CareersError } from '../utils/errors';
import { pdfCompatibilityMessage } from '../../lib/pdfCompatibility';
import { sanitizeText } from '../utils/sanitize';
import { validateResumeFile } from './validate';

/** Below this many characters a PDF is treated as image-only. */
const MIN_TEXT_CHARS = 120;

export interface ExtractOptions {
  /** Allow the OCR fallback for image-only PDFs. */
  ocrEnabled: boolean;
  /** OCR progress 0–100 (OCR is by far the slowest path). */
  onOcrProgress?: (pct: number) => void;
}

export async function extractResumeText(
  file: File,
  { ocrEnabled, onOcrProgress }: ExtractOptions
): Promise<ExtractionResult> {
  const { kind } = await validateResumeFile(file);
  const bytes = await file.arrayBuffer();

  if (kind === 'pdf') {
    const compatibilityMessage = pdfCompatibilityMessage();
    if (compatibilityMessage) throw new CareersError('validation', compatibilityMessage);
    const { extractPdfText, renderPdfPages } = await import('./pdf');
    const { text, pages } = await extractPdfText(bytes);
    // A scan can carry a text layer that is only a watermark or footer repeated on
    // every page. That passes the length check but is not the document.
    const watermarkOnly = text.length >= MIN_TEXT_CHARS && !hasRealText(text);
    if (text.length >= MIN_TEXT_CHARS && !(watermarkOnly && ocrEnabled)) {
      return { text: finalize(text), method: 'pdf-text', pages };
    }
    if (watermarkOnly) {
      // OCR is on: read the page images, and keep the text layer if OCR does no better.
      const { ocrImages } = await import('./ocr');
      const ocrText = await ocrImages(await renderPdfPages(bytes), onOcrProgress).catch(() => '');
      if (ocrText.length >= MIN_TEXT_CHARS && distinctWords(ocrText) > distinctWords(text)) {
        return { text: finalize(ocrText), method: 'ocr', pages };
      }
      return { text: finalize(text), method: 'pdf-text', pages };
    }
    if (!ocrEnabled) {
      throw new CareersError(
        'validation',
        'This PDF contains no selectable text (it looks scanned). Enable OCR in Careers → Settings or upload a text-based PDF.'
      );
    }
    const { ocrImages } = await import('./ocr');
    const images = await renderPdfPages(bytes);
    const ocrText = await ocrImages(images, onOcrProgress);
    if (ocrText.length < MIN_TEXT_CHARS) {
      throw new CareersError(
        'extraction',
        'OCR could not recover readable text from this scanned PDF. Try a clearer scan or a text-based export.'
      );
    }
    return { text: finalize(ocrText), method: 'ocr', pages };
  }

  if (kind === 'docx') {
    const { extractDocxText } = await import('./docx');
    const text = await extractDocxText(bytes);
    if (text.length < MIN_TEXT_CHARS) {
      throw new CareersError('extraction', 'This document appears to be empty. Please check the file and try again.');
    }
    return { text: finalize(text), method: 'docx', pages: null };
  }

  // Legacy binary .doc
  const { extractDocText } = await import('./doc');
  return { text: finalize(extractDocText(bytes)), method: 'doc', pages: null };
}

function distinctWords(text: string): number {
  return new Set(text.toLowerCase().match(/\p{L}{2,}/gu) ?? []).size;
}

/** A real document uses many different words; a repeated watermark uses a handful. */
export const MIN_DISTINCT_WORDS = 25;
export function hasRealText(text: string): boolean {
  return distinctWords(text) >= MIN_DISTINCT_WORDS;
}

function finalize(text: string): string {
  const clean = sanitizeText(text);
  if (clean.length < MIN_TEXT_CHARS) {
    throw new CareersError('extraction', 'Too little readable text was found in this file to analyse.');
  }
  return clean;
}
