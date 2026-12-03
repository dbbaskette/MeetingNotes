import { describe, expect, it } from 'vitest';
import { canSplitMeeting, dismissSplitBanner, splitBannerApplies, splitBannerDismissed } from './split-banner';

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
