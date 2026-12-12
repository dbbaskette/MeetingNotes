import { useEffect, useRef, useState } from 'react';
import { api } from '../../../ipc/client';

// Recovery writes are local to this meeting's library. Never publish drafts as
// saved notes, put them into search, or send them to the summary model.
export function useDraftBackup(
  id: string | undefined,
  kind: 'summary' | 'personal',
  baseline: string,
  body: string,
) {
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (!id) return;
    let live = true;
    const changed = body !== baseline;
    if (!changed && !dirty.current) return;
    dirty.current = changed;
    const flush = () => {
      clearTimeout(pending.current);
      void api.meetings
        .saveDraft(id, kind, changed ? { baseline, body } : null)
        .then((result) => {
          if (live)
            setProblem(changed && !result ? 'Recovery unavailable. Save your edits before closing.' : '');
        })
        .catch(() => {
          if (live) setProblem('Recovery unavailable. Save your edits before closing.');
        });
    };
    if (changed) pending.current = setTimeout(flush, 250);
    else flush();
    const discard = () => {
      clearTimeout(pending.current);
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('mn:discard-drafts', discard);
    return () => {
      live = false;
      clearTimeout(pending.current);
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('mn:discard-drafts', discard);
    };
  }, [id, kind, baseline, body]);
  return problem;
}
