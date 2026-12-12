import { useEffect, useMemo, useState } from 'react';
import { findManualTerms } from '../../../../shared/terminology-matcher';
import type { TermReview, TermScope } from '../../../../shared/terminology';
import { api } from '../../ipc/client';

export function correctionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

// The request identity is checked during render too. A late response can
// never enable a replacement for text entered after the request started.
export function useCorrectionPreview(
  meetingId: string,
  artifact: TermScope,
  version: string | null,
  draft: string | undefined,
  source: string,
  caseSensitive: boolean,
  wholeWords: boolean,
  enabled: boolean,
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ request: object; review?: TermReview; error?: string }>();
  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener('mn:terminology-changed', refresh);
    return () => window.removeEventListener('mn:terminology-changed', refresh);
  }, []);
  const request = useMemo(
    () => ({
      input: source ? { meetingId, artifact, source, caseSensitive, wholeWords } : { meetingId, artifact },
      draft,
      version,
      revision,
    }),
    [meetingId, artifact, draft, version, revision, source, caseSensitive, wholeWords],
  );
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timer = window.setTimeout(
      async () => {
        try {
          const review: TermReview =
            request.draft === undefined
              ? await api.terminology.preview(request.input)
              : {
                  matches: request.input.source
                    ? findManualTerms([request.draft], {
                        ...request.input,
                        source: request.input.source,
                      }).map((m) => ({ ...m, artifact: 'summary' as const }))
                    : [],
                  history: [],
                  revision: '',
                  stale: false,
                  previousCorrections: false,
                };
          if (!cancelled) setResult({ request, review });
        } catch (error) {
          if (!cancelled) setResult({ request, error: correctionError(error) });
        }
      },
      request.input.source ? 140 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, enabled]);

  return {
    review: result?.request === request ? result.review : undefined,
    error: result?.request === request ? result.error : undefined,
    refresh: () => setRevision((n) => n + 1),
    input: request.input,
  };
}
