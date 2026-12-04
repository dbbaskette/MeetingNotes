import { expect, it } from 'vitest';
import { validateSetting } from './settings-validation.js';
it('accepts only explicit booleans for voice auto-matching', () => {
  expect(validateSetting('autoMatchSpeakers', true)).toBe(true);
  expect(validateSetting('autoMatchSpeakers', false)).toBe(false);
  for (const value of ['true', 'false', 1, null, undefined]) expect(() => validateSetting('autoMatchSpeakers', value)).toThrow();
});
it('validates types, enum values and finite bounds at the IPC boundary', () => {
  expect(() => validateSetting('theme', 'purple')).toThrow();
  expect(() => validateSetting('autoRecordZoom', 'yes')).toThrow();
  expect(() => validateSetting('autoDetectMeetings', {browserTabs: true, nativeApps: false, silenceMs: Infinity})).toThrow();
  expect(validateSetting('audioWatchPath', '')).toBe('');
});
it('validates the silence prompt settings: a boolean switch and whole seconds inside their ranges', () => {
  expect(validateSetting('autoStopOnSilence', false)).toBe(false);
  expect(validateSetting('autoStopOnSilence', true)).toBe(true);
  for (const value of ['false', 0, null, undefined]) expect(() => validateSetting('autoStopOnSilence', value)).toThrow();
  for (const value of [30, 120, 1800]) expect(validateSetting('silencePromptAfterS', value)).toBe(value);
  for (const value of [29, 1801, 0, -120, 90.5, '120', null, Infinity, NaN]) expect(() => validateSetting('silencePromptAfterS', value)).toThrow();
  for (const value of [10, 60, 600]) expect(validateSetting('silenceCountdownS', value)).toBe(value);
  for (const value of [9, 601, 0, -60, 30.5, '60', null, Infinity, NaN]) expect(() => validateSetting('silenceCountdownS', value)).toThrow();
});
it('accepts only the supported numeric context lengths', () => {
  for (const value of [0, 8192, 16384, 32768]) expect(validateSetting('llmContextLength', value)).toBe(value);
  for (const value of ['8192', -1, 8192.5, Infinity, NaN, 999999]) expect(() => validateSetting('llmContextLength', value)).toThrow();
});
it('accepts only the two transcription engines', () => {
  for (const value of ['apple', 'whisperkit']) expect(validateSetting('transcriptionEngine', value)).toBe(value);
  for (const value of ['whisper', 'whisper-server', 'WhisperKit', '', null, true]) expect(() => validateSetting('transcriptionEngine', value)).toThrow();
});
it('rejects prototype keys, managed settings, malformed and unsafe endpoints', () => {
  for (const key of ['toString', '__proto__', 'obsidian', 'googleRefreshTokenEnc', 'speechProvider', 'sttUrl', 'sttModel']) expect(() => validateSetting(key, null)).toThrow();
  for (const value of ['local', 'file:///tmp/private', 'https://user:secret@example.org']) expect(() => validateSetting('lmStudioUrl', value)).toThrow();
  expect(() => validateSetting('webhookUrl', 'http://example.org')).toThrow('HTTPS');
  expect(validateSetting('webhookUrl', 'http://localhost:8080/hook')).toBe('http://localhost:8080/hook');
});
it('accepts only explicit booleans for calendar-aware recording, off by default (#253)', () => {
  expect(validateSetting('calendarAware', true)).toBe(true);
  expect(validateSetting('calendarAware', false)).toBe(false);
  for (const value of ['true', 1, null, undefined, { on: true }]) expect(() => validateSetting('calendarAware', value)).toThrow();
});
it('accepts mac or google as the calendar source, and keeps granted Google scopes out of reach', () => {
  expect(validateSetting('calendarSource', 'mac')).toBe('mac');
  expect(validateSetting('calendarSource', 'google')).toBe('google');
  for (const value of ['Google', 'outlook', '', null, true]) expect(() => validateSetting('calendarSource', value)).toThrow();
  for (const value of [null, ['https://www.googleapis.com/auth/calendar.events.readonly']])
    expect(() => validateSetting('googleGrantedScopes', value)).toThrow('dedicated controls');
});
it('validates the next-meeting settings: a boolean switch, countdown seconds, and reminder minutes or 0', () => {
  expect(validateSetting('autoSplitOnNextMeeting', false)).toBe(false);
  expect(validateSetting('autoSplitOnNextMeeting', true)).toBe(true);
  for (const value of ['true', 1, null, undefined]) expect(() => validateSetting('autoSplitOnNextMeeting', value)).toThrow();
  for (const value of [15, 90, 600]) expect(validateSetting('boundaryCountdownS', value)).toBe(value);
  for (const value of [14, 601, 0, -90, 45.5, '90', null, Infinity, NaN]) expect(() => validateSetting('boundaryCountdownS', value)).toThrow();
  for (const value of [0, 15, 60, 480]) expect(validateSetting('longRecordingReminderMin', value)).toBe(value);
  for (const value of [1, 14, 481, -60, 60.5, '60', null, Infinity, NaN]) expect(() => validateSetting('longRecordingReminderMin', value)).toThrow();
});
