// A disposition belongs to exactly one native capture. Omission keeps the
// configured automation for ordinary, menu-bar and automatic stops.
export const recordingDispositions = ['process', 'keep', 'discard'] as const;
export type RecordingDisposition = typeof recordingDispositions[number];
export type RecordingStopResult = {
  disposition: RecordingDisposition;
  meetingId: string;
};
