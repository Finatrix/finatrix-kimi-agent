import { describe, expect, it } from 'vitest';
import {
  MAX_QUESTION_CHARS, MONTHLY_REVIEW_QUESTION, MONTHLY_REVIEW_QUESTION_TRACK_ONLY,
  SUGGESTED_PROMPTS, sanitizeQuestion,
} from '../tools/ai/prompts';
import { BRIEFING_QUESTION, COMPARISON_QUESTION, FORECAST_QUESTION } from '../tools/ai/briefing';
import { SETUP_QUESTIONS } from '../tools/ai/setupHelp';

// sanitizeQuestion cuts anything longer than the cap, so a preset question that
// runs over loses its tail (the monthly review lost its last sections).
describe('preset AI questions fit the question cap', () => {
  const presets: Array<[string, string]> = [
    ['monthly review', MONTHLY_REVIEW_QUESTION],
    ['monthly review (track only)', MONTHLY_REVIEW_QUESTION_TRACK_ONLY],
    ...[BRIEFING_QUESTION, FORECAST_QUESTION, COMPARISON_QUESTION, ...SETUP_QUESTIONS].map((q): [string, string] => [q, q]),
    ...SUGGESTED_PROMPTS.map((q): [string, string] => [q, q]),
  ];

  it.each(presets)('%s', (_name, question) => {
    expect(question.length).toBeLessThanOrEqual(MAX_QUESTION_CHARS);
    expect(sanitizeQuestion(question)).toBe(question);
  });

  it('keeps every section of the monthly review', () => {
    for (const part of [
      'headline:', 'highlights:', 'chart:', 'answer:', 'Budget adherence', 'Biggest expense and biggest category',
      'Compared with last month', 'What went well', 'Where to improve', 'What to do next month',
    ]) expect(MONTHLY_REVIEW_QUESTION).toContain(part);
  });
});
