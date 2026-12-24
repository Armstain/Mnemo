import { describe, expect, it } from 'vitest';
import { sameWords, withoutLead, withoutStep } from '@/utils/text';

describe('saying the same thing twice', () => {
  it('ignores case and punctuation', () => {
    expect(sameWords('Q4 roadmap draft for Priya', 'q4 roadmap draft, for Priya.')).toBe(true);
    expect(sameWords('Book idea', 'Book ideas')).toBe(false);
  });

  it('drops a title repeated at the start of a preview', () => {
    expect(withoutLead('Book idea: a short story about a lighthouse', 'Book idea')).toBe('A short story about a lighthouse');
    expect(withoutLead('Groceries for Sunday — feta, lemons', 'Groceries for Sunday')).toBe('Feta, lemons');
    expect(withoutLead('Q4 roadmap draft for Priya', 'Q4 roadmap draft for Priya')).toBe('');
  });

  it('only drops whole words, and leaves other text alone', () => {
    expect(withoutLead('Bookkeeping for March', 'Book')).toBe('Bookkeeping for March');
    expect(withoutLead('Call the plumber', 'Passport renewal')).toBe('Call the plumber');
  });

  it('works for Bangla', () => {
    expect(withoutLead('বাজার: ডিম, দুধ', 'বাজার')).toBe('ডিম, দুধ');
    expect(sameWords('কাল মিটিং', 'কাল মিটিং।')).toBe(true);
  });
});

describe('next step in a resume preview', () => {
  it('removes a repeated closing clause or sentence across languages', () => {
    expect(withoutStep('Draft ready, test on mobile.', 'Test on mobile')).toBe('Draft ready');
    expect(withoutStep('Ready. Call Sam!', 'Call Sam')).toBe('Ready.');
    expect(withoutStep('শেষ। বাজার করো।', 'বাজার করো')).toBe('শেষ।');
    expect(withoutStep('Test on mobile.', 'Test on mobile')).toBe('');
  });

  it('keeps context that only partially overlaps a step', () => {
    expect(withoutStep('Remember to call Sam', 'Call Sam')).toBe('Remember to call Sam');
    expect(withoutStep('Call Sam tomorrow.', 'Call Sam')).toBe('Call Sam tomorrow.');
    expect(withoutStep('Call Sam.')).toBe('Call Sam.');
  });
});
