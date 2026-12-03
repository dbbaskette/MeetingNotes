import { describe, expect, it } from 'vitest';
import {
  canSplitMeeting, dismissSplitBanner, splitBannerApplies, splitBannerDismissed, splitRestoreNotice, splitSuggestionLabel,
} from './split-banner';

describe('split labels and notices', () => {
  it('labels a suggestion with its offset and, when known, the local clock time', () => {
    expect(splitSuggestionLabel({ atS: 5318, reason: 'speakers', score: 1, detail: 'speakers change', clockTime: '12:29 PM' }))
      .toBe('1:28:38 in · 12:29 PM — speakers change');
    expect(splitSuggestionLabel({ atS: 3600, reason: 'calendar', detail: 'calendar meeting ended' }))
      .toBe('1:00:00 in — calendar meeting ended');
  });

  it('explains a restored split original and stays quiet otherwise', () => {
    expect(splitRestoreNotice({ restored: true, splitInto: ['a', 'b'] })).toBe('The two meetings made from this recording are still in your Library.');
    expect(splitRestoreNotice(true)).toBeNull();
    expect(splitRestoreNotice(false)).toBeNull();
  });
});

function memoryStore() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
}

describe('split banner', () => {
  it('remembers a dismissal per meeting', () => {
    const store = memoryStore();
    expect(splitBannerDismissed('a', store)).toBe(false);
    dismissSplitBanner('a', store);
    dismissSplitBanner('a', store);
    expect(splitBannerDismissed('a', store)).toBe(true);
    expect(splitBannerDismissed('b', store)).toBe(false);
    expect(JSON.parse(store.getItem('splitBannerDismissed')!)).toEqual(['a']);
  });

  it('survives unreadable or unavailable storage', () => {
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('blocked'); } };
    expect(splitBannerDismissed('a', broken)).toBe(false);
    expect(() => dismissSplitBanner('a', broken)).not.toThrow();
  });

  it('applies to finished meetings and allows splitting only idle audio of two minutes or more', () => {
    expect(splitBannerApplies({ status: 'done' })).toBe(true);
    expect(splitBannerApplies({ status: 'awaiting_user' })).toBe(true);
    expect(splitBannerApplies({ status: 'processing' })).toBe(false);
    expect(canSplitMeeting({ status: 'done', durationS: 120, audioPath: '/a.m4a' })).toBe(true);
    expect(canSplitMeeting({ status: 'done', durationS: 119, audioPath: '/a.m4a' })).toBe(false);
    expect(canSplitMeeting({ status: 'processing', durationS: 3600, audioPath: '/a.m4a' })).toBe(false);
    expect(canSplitMeeting({ status: 'failed', durationS: null, audioPath: '/a.m4a' })).toBe(false);
  });
});
