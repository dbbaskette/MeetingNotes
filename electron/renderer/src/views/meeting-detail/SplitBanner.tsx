// electron/renderer/src/views/meeting-detail/SplitBanner.tsx
// A gentle notice when the recording looks like two meetings (strong speaker
// change, or a calendar meeting that ended long before the recording did).
// It only offers the Split dialog; dismissing it is remembered per meeting.
import { useEffect, useState } from 'react';
import { api } from '../../ipc/client';
import { dismissSplitBanner, splitBannerApplies, splitBannerDismissed } from './split-banner';

export function SplitBanner({ meeting, onReview }: {
  meeting: { id: string; status: string };
  onReview: () => void;
}): React.JSX.Element | null {
  const applies = splitBannerApplies(meeting);
  const [dismissed, setDismissed] = useState(() => splitBannerDismissed(meeting.id));
  const [looksLikeTwo, setLooksLikeTwo] = useState(false);

  useEffect(() => { setDismissed(splitBannerDismissed(meeting.id)); setLooksLikeTwo(false); }, [meeting.id]);

  useEffect(() => {
    if (!applies || dismissed) return;
    let live = true;
    // The cheap, cached check; the full preview loads only when the dialog opens.
    // Called inside the promise chain so a missing or throwing bridge method
    // (an older preload, a test double) cannot take the meeting page down.
    Promise.resolve().then(() => api.meetings.splitHint(meeting.id))
      .then((p) => { if (live) setLooksLikeTwo(!!p?.looksLikeTwo); })
      .catch(() => { /* a hint only; stay quiet */ });
    return () => { live = false; };
  }, [meeting.id, applies, dismissed]);

  if (!applies || dismissed || !looksLikeTwo) return null;
  return (
    <div role="status" className="px-5 py-2 border-b border-surface-border bg-surface-sunken/50 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="flex-1 min-w-0 text-ink">This recording may contain two meetings.</span>
      <button type="button" onClick={onReview}
        className="font-semibold text-brand-indigo hover:underline rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-indigo/40">
        Review split…
      </button>
      <button type="button" aria-label="Dismiss: this recording may contain two meetings"
        onClick={() => { dismissSplitBanner(meeting.id); setDismissed(true); }}
        className="text-ink-muted hover:text-ink rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-indigo/40">
        Dismiss
      </button>
    </div>
  );
}
