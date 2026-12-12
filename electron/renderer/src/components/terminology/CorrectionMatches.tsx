import { useEffect, useRef } from 'react';
import type { TermMatch } from '../../../../shared/terminology';
import { Icon } from '../icons';

function documentName(artifact?: string) {
  return artifact === 'transcript' ? 'Transcript' : 'Notes';
}

// The matcher includes up to 60 characters to the left. Using the offset
// distinguishes two nearby occurrences of the same phrase.
function Context({ match, replacement }: { match: TermMatch; replacement: string }) {
  const offset = Math.min(match.start, 60);
  const prefix = match.context.slice(0, offset);
  const suffix = match.context.slice(offset + match.before.length);
  const left = prefix.slice(prefix.lastIndexOf('\n') + 1).replace(/^\s*(?:#{1,6}|[-*+])\s+/, '');
  const right = suffix.split('\n', 1)[0]!;
  return (
    <span className="correction-context">
      {match.start > offset && !prefix.includes('\n') && '…'}
      {left}
      <mark>{match.before}</mark>
      {replacement && (
        <>
          <Icon name="arrow-right" className="inline mx-1 w-3.5 h-3.5" />
          <ins>{replacement}</ins>
        </>
      )}
      {right}
      {right.length === 60 && '…'}
    </span>
  );
}

export function CorrectionMatches({
  matches,
  index,
  selected,
  onFocusMatch,
  onToggle,
  replacement,
  busy,
}: {
  matches: TermMatch[];
  index: number;
  selected: Set<string>;
  onFocusMatch: (index: number) => void;
  onToggle: (key: string) => void;
  replacement?: string;
  busy: boolean;
}) {
  // Keep the DOM bounded even at the service limit of 2,000 per document.
  const pageSize = 40;
  const start = Math.floor(index / pageSize) * pageSize;
  const current = useRef<HTMLDivElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [index, matches]);
  return (
    <>
      <div className="correction-list" role="group" aria-label="Matches">
        {matches.slice(start, start + pageSize).map((m, i) => {
          const active = start + i === index;
          const label = documentName(m.artifact);
          return (
            <div
              key={m.key}
              className="correction-row"
              ref={active ? current : undefined}
              aria-current={active ? 'true' : undefined}
            >
              <input
                type="checkbox"
                aria-label={`Include ${label} match ${start + i + 1}`}
                disabled={busy}
                checked={selected.has(m.key)}
                onChange={() => onToggle(m.key)}
              />
              <button type="button" disabled={busy} onClick={() => onFocusMatch(start + i)}>
                <span className="correction-location">{label}</span>
                <Context match={m} replacement={replacement ?? m.after} />
              </button>
            </div>
          );
        })}
      </div>
      {matches.length > pageSize && (
        <div className="flex items-center justify-between text-xs">
          <button
            className="btn-secondary"
            disabled={busy || start === 0}
            onClick={() => onFocusMatch(start - pageSize)}
          >
            Previous page
          </button>
          {start + 1}–{Math.min(start + pageSize, matches.length)} of {matches.length}
          <button
            className="btn-secondary"
            disabled={busy || start + pageSize >= matches.length}
            onClick={() => onFocusMatch(start + pageSize)}
          >
            Next page
          </button>
        </div>
      )}
    </>
  );
}
