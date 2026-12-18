import { agenda } from '../../../shared/briefing';
import type { GroupBrief } from '../../../shared/productivity';
import { requestNavigation } from '../lib/deep-link';

export function MeetingContinuity({ brief, onClose }: { brief: GroupBrief; onClose?: () => void }) {
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const rows = agenda(brief, today);
  if (!rows.length) return null;
  const topics = [...new Set(rows.map(row => row.topic))];
  const first = topics.slice(0, 3).map(topic => rows.find(row => row.topic === topic)!);
  const rest = rows.filter(row => !first.includes(row));
  function source(row: typeof rows[number]) {
    return <button key={row.text} className="block text-left w-full py-1.5 hover:underline break-words"
      title={`Open ${row.source} · Jump to audio when the quote matches`}
      onClick={() => { onClose?.(); requestNavigation({ kind: 'detail', id: row.meetingId, quote: row.quote }); }}>
      <span className="text-brand-indigo font-semibold">{row.topic} · </span>{row.text}
      <span className="block text-xs text-ink-muted">{row.source} →</span>
    </button>;
  }
  return <section aria-label="Meeting preparation" className="text-sm">
    {first.map(source)}
    {rest.length > 0 && <details>
      <summary className="cursor-pointer font-semibold py-1">More from previous meetings · {rest.length}</summary>
      {rest.map(source)}
    </details>}
  </section>;
}
