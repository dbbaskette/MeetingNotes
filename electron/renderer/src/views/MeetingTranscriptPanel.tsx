import type {Bookmark} from '../../../shared/journal';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/icons';
import { splitHighlight } from '../lib/find-highlight';
import { TranscriptWindow } from '../components/TranscriptWindow';
import { api } from '../ipc/client';
import { useToast } from '../components/Toasts';
import { SegmentedControl } from '../components/SegmentedControl';
import { speakerText } from '../theme/tokens';
import { speakerColorIndex } from '../lib/speaker-colors';
import { parseTranscript, fmtTimestamp, groupConsecutiveBySpeaker, formatTranscriptForExport, activeLineIndexAt, type TranscriptLine, type TranscriptGroup, type ExportFormat } from '../lib/transcript-lines';
import type { MeetingDetail } from './MeetingDetailView';

type TranscriptViewMode = 'lines' | 'grouped';
const VIEW_MODE_KEY = 'mn:transcript-view-mode';

function readStoredViewMode(): TranscriptViewMode {
  if (typeof localStorage === 'undefined') return 'lines';
  const v = localStorage.getItem(VIEW_MODE_KEY);
  return v === 'grouped' ? 'grouped' : 'lines';
}

export function TranscriptPanel({
  marks,
  meeting, showRaw, currentTime, onSeek, seekRevision, corrections,
}: {
  marks?:Bookmark[];
  corrections?: (find: string) => React.ReactNode;
  meeting: MeetingDetail;
  showRaw: boolean;
  seekRevision?: number;
  currentTime: number;
  onSeek: (seconds: number) => void;
}): React.JSX.Element {
  const body = meeting.transcriptMd ?? meeting.rawTranscriptText ?? '';
  const parsed = useMemo(() => parseTranscript(body), [body]);
  const labels=useMemo(()=>{
    const map=new Map<number,string>();
    for(const b of marks??[]){
      const i=activeLineIndexAt(parsed.lines,b.seconds);
      if(i>=0)map.set(i,[map.get(i),b.kind+' '+fmtTimestamp(b.seconds)].filter(Boolean).join(' · '));
    }
    return map;
  },[marks,parsed.lines]);
  const [viewMode, setViewMode] = useState<TranscriptViewMode>(readStoredViewMode);
  const groups = useMemo(
    () => viewMode === 'grouped' ? groupConsecutiveBySpeaker(parsed.lines) : [],
    [parsed.lines, viewMode],
  );
  useEffect(() => {
    try { localStorage.setItem(VIEW_MODE_KEY, viewMode); } catch { /* private mode */ }
  }, [viewMode]);

  // Speaker → palette index by first appearance (#A4), sharing the avatar
  // palette so the tinted name matches the speaker's rail color language.
  // Memoized on the parsed lines; each row receives the resolved color as
  // a PRIMITIVE string prop so React.memo on the rows keeps bailing.
  const colorIdxBySpeaker = useMemo(() => speakerColorIndex(parsed.lines), [parsed.lines]);
  const speakerColor = (speaker: string): string =>
    speakerText(colorIdxBySpeaker.get(speaker) ?? 0);

  // Active line = the one whose [start, nextStart) window covers currentTime.
  // Computed ONCE per render here so each row receives a stable primitive
  // `active` boolean — React.memo on the rows then bails everything except
  // the (at most) two rows whose `active` flipped on this tick.
  const activeIdx = useMemo(
    () => activeLineIndexAt(parsed.lines, currentTime),
    [parsed.lines, currentTime],
  );

  // Active group = the group whose lineIndices range contains activeIdx.
  // Stored as a number for the same scrollIntoView trigger; -1 means none.
  const groupByLine = useMemo(()=>{const indexes:number[]=[];groups.forEach((group,index)=>group.lineIndices.forEach(line=>{indexes[line]=index;}));return indexes;},[groups]);
  const activeGroupIdx = activeIdx < 0 ? -1 : groupByLine[activeIdx] ?? -1;
  const [find, setFind] = useState('');
  const [matchIndex, setMatchIndex] = useState<number | null>(null);
  const [jump, setJump] = useState<{ index: number; nonce: number } | null>(null);
  const deferredFind = useDeferredValue(find.trim());
  const matches = useMemo(() => {
    const needle = deferredFind.toLowerCase();
    const indexes: number[] = [];
    if (needle) parsed.lines.forEach((line, index) => {
      if (line.speaker.toLowerCase().includes(needle) || line.text.toLowerCase().includes(needle)) indexes.push(index);
    });
    return indexes;
  }, [parsed.lines, deferredFind]);
  const estimate=useCallback((index:number)=>viewMode==='lines'?30+22*Math.ceil((parsed.lines[index]!.text.length+30)/70):52+22*Math.ceil(groups[index]!.text.length/70),[viewMode,parsed.lines,groups]);
  function goMatch(direction: 1 | -1): void {
    if (!matches.length || deferredFind !== find.trim()) return;
    const current = matchIndex ?? (direction === 1 ? -1 : 0);
    const next = (current + direction + matches.length) % matches.length;
    setMatchIndex(next);
    const line = matches[next]!;
    setJump({ index: viewMode === 'lines' ? line : groupByLine[line]!, nonce: Date.now() });
  }
  useEffect(() => { setMatchIndex(null); setJump(null); }, [body, find, viewMode]);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  useEffect(()=>{const key=(event:KeyboardEvent):void=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='f'&&panelRef.current?.getClientRects().length&&!document.querySelector('[aria-modal="true"]')){event.preventDefault();findRef.current?.focus();findRef.current?.select();}};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[]);

  if (body === '') {
    return (
      <div className="text-sm text-ink-muted italic">
        No transcript yet. Waiting for the transcribe stage to finish.
      </div>
    );
  }
  if (parsed.hasUnparsed || parsed.lines.length === 0) {
    // Raw / partial transcript — just render as prose.
    return (
      <>
        {corrections?.(find)}
        {showRaw && (
          <div className="mb-3 text-xs text-status-warnText bg-status-warnBg border border-status-warn/40 rounded-lg px-3 py-2">
            Early preview — raw transcription output. Speaker labels and timestamps
            will be filled in once diarization + merge finish.
          </div>
        )}
        <div className="text-sm leading-relaxed whitespace-pre-wrap font-sans">
          {body}
        </div>
      </>
    );
  }

  return (
    <div className="space-y-2">
      {/* View toggle + export. Right-aligned so they sit in the
          existing tab-row's empty space without forcing the transcript
          text down. The view toggle's two buttons share a pill so the
          active state is unambiguous; export is a separate group with
          a menu for the format choice. */}
      <div className="flex items-center justify-end gap-2 -mt-2 mb-1">
        <SegmentedControl label="Transcript layout" value={viewMode} onChange={setViewMode}
          options={[
            { value: 'lines', label: 'Per line', title: 'Show every timestamped line as its own row' },
            { value: 'grouped', label: 'Grouped', title: 'Collapse consecutive same-speaker lines into one paragraph' },
          ]} />
        <ExportTranscriptButton
          lines={parsed.lines}
          viewMode={viewMode}
          meeting={meeting}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input ref={findRef} aria-label="Find in full transcript" value={find} onChange={event=>setFind(event.target.value)} placeholder="Find in transcript…" className="input-sm"
          onKeyDown={event=>{
            if(event.key==='Enter'){event.preventDefault();goMatch(event.shiftKey ? -1 : 1);}
            // Esc clears the search first; a second Esc is left for the page.
            else if(event.key==='Escape'&&find){event.preventDefault();event.stopPropagation();setFind('');}
          }}/>
        {find&&<button type="button" className="btn-secondary !px-1.5" aria-label="Clear find" title="Clear (Esc)" onClick={()=>{setFind('');findRef.current?.focus();}}><Icon name="x" className="w-3 h-3" /></button>}
        {corrections?.(find)}
        {find&&<><span role="status" aria-live="polite">{matchIndex !== null && matches.length > 0 && (matchIndex + 1) + ' / '}{matches.length} {matches.length===1?'match':'matches'}</span><button className="btn-secondary" disabled={!matches.length} onClick={()=>goMatch(-1)}>Previous</button><button className="btn-secondary" disabled={!matches.length} onClick={()=>goMatch(1)}>Next</button></>}
        <button className="btn-secondary" onClick={()=>{void navigator.clipboard.writeText(body).then(()=>toast.show({message:'Transcript copied',durationMs:3000})).catch(error=>toast.show({message:`Could not copy transcript: ${(error as Error).message}`,variant:'error'}));}}>Copy full transcript</button>
        <span className="text-ink-muted">Up / Down moves between transcript rows.</span>
      </div>
      <div ref={panelRef} className="text-sm leading-relaxed font-sans pr-1">
        <TranscriptWindow key={viewMode} contentRevision={body} count={viewMode==='lines'?parsed.lines.length:groups.length} estimate={estimate}
          active={viewMode==='lines'?activeIdx:activeGroupIdx} seekRevision={seekRevision} jump={jump}
          renderRow={i=>viewMode==='lines'?<TranscriptLineRow label={labels.get(i)} lineIndex={i} line={parsed.lines[i]!} active={i===activeIdx} speakerColor={speakerColor(parsed.lines[i]!.speaker)} find={deferredFind} onSeek={onSeek}/>:
            <TranscriptGroupRow label={labels.size?groups[i]!.lineIndices.map(n=>labels.get(n)).filter(Boolean).join(' · '):undefined} group={groups[i]!} active={i===activeGroupIdx} speakerColor={speakerColor(groups[i]!.speaker)} find={deferredFind} onSeek={onSeek}/>}
        />
      </div>
    </div>
  );
}

/** Export-as menu next to the view toggle. Click → small popover with
 *  "Markdown (.md)" / "Plain text (.txt)" choices. The chosen format
 *  uses formatTranscriptForExport() with the active view mode, then
 *  hands the string off to the transcript:export IPC which shows the
 *  native save dialog and writes the file. */
function ExportTranscriptButton({
  lines, viewMode, meeting,
}: {
  lines: readonly TranscriptLine[];
  viewMode: 'lines' | 'grouped';
  meeting: { title: string; startedAt: string | null };
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const toast = useToast();

  // Click-outside to dismiss. Mounted only while the menu is open.
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent): void => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  // Slug-from-title helper — for the default save filename. Falls back
  // to the literal "transcript" when the title is empty/all-symbols.
  function defaultName(format: ExportFormat): string {
    const slug = (meeting.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'transcript';
    const suffix = viewMode === 'grouped' ? '-grouped' : '';
    return `${slug}${suffix}.transcript.${format}`;
    // Note: `.transcript.<ext>` keeps the filename distinct from the
    // summary export the user might do later.
  }

  async function exportAs(format: ExportFormat): Promise<void> {
    if (busy) return;
    setOpen(false);
    setBusy(true);
    try {
      const content = formatTranscriptForExport(lines, {
        title: meeting.title,
        startedAt: meeting.startedAt,
        viewMode,
        format,
      });
      const result = await api.meetings.exportTranscript({
        content,
        defaultName: defaultName(format).replace(/\.(md|txt)$/, ''),
        format,
      });
      if (result.path) {
        toast.show({ message: `Exported to ${result.path}`, durationMs: 4000 });
      }
    } catch (e) {
      toast.show({
        message: `Export failed: ${(e as Error).message}`,
        durationMs: 5000,
      });
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || lines.length === 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title="Export transcript"
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-full border border-surface-border bg-surface px-2.5 py-1
                   text-ink-muted hover:text-ink hover:border-ink/30
                   disabled:opacity-50 disabled:cursor-not-allowed transition"
      >
        <svg viewBox="0 0 24 24" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
        <span>Export</span>
        <svg viewBox="0 0 24 24" className="w-2.5 h-2.5 opacity-70" fill="none" stroke="currentColor" strokeWidth={2.5}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 z-30 min-w-[200px] bg-surface rounded-lg border border-surface-border shadow-pop overflow-hidden text-sm"
        >
          <ExportMenuItem
            label="Markdown (.md)"
            sublabel="Bold names, blockquoted text"
            onClick={() => void exportAs('md')}
          />
          <ExportMenuItem
            label="Plain text (.txt)"
            sublabel="No formatting, sharable anywhere"
            onClick={() => void exportAs('txt')}
          />
        </div>
      )}
    </div>
  );
}

function ExportMenuItem({
  label, sublabel, onClick,
}: {
  label: string;
  sublabel: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      role="menuitem"
      type="button"
      onClick={onClick}
      className="w-full text-left px-3 py-2 hover:bg-surface-sunken transition"
    >
      <div className="font-medium text-ink">{label}</div>
      <div className="text-[11px] text-ink-muted">{sublabel}</div>
    </button>
  );
}

// Transcript rows are memoized: during playback the panel re-renders once
// per second (quantized currentTime), and without memo every one of the
// potentially thousands of rows would be reconciled per tick. Each row
// receives only stable-identity props (line/group objects from a useMemo'd
// parse, the useCallback'd onSeek) plus a primitive
// `active` boolean — so memo bails on all rows except the two whose
// `active` flag flipped.
const TranscriptLineRow = memo(function TranscriptLineRow({
  label,lineIndex, line, active, speakerColor, find, onSeek,
}: {
  /** Find needle; matches inside the speaker and text are marked. */
  find: string;
  lineIndex:number;
  line: TranscriptLine;
  label?:string;
  active: boolean;
  /** Palette color for this line's speaker (#A4). A primitive string
   *  computed from the parent's memoized first-appearance map, so it's
   *  value-stable across playback ticks and memo keeps bailing. */
  speakerColor: string;
  onSeek: (seconds: number) => void;
}): React.JSX.Element {
  return (
    <button
      onClick={() => onSeek(line.seconds)}
      title={`Jump to ${fmtTimestamp(line.seconds)}`}
      className={`w-full text-left rounded-md px-2 py-1 mb-0.5 transition-colors
        ${active
          ? 'bg-brand-indigo/10 ring-1 ring-brand-indigo/30'
          : 'hover:bg-surface-sunken'}`}
    >
      <span className="font-mono text-[11px] text-ink-muted tabular-nums mr-2">
        {fmtTimestamp(line.seconds)}
      </span>
      <span className="font-semibold mr-2" style={{ color: speakerColor }}><Highlighted text={line.speaker} find={find} /></span>
      {label&&<span className="mn-tag mr-2">{label}</span>}
      <span data-correction-line={lineIndex}><Highlighted text={line.text} find={find} /></span>
    </button>
  );
});

/** Text with every occurrence of the Find needle marked. */
function Highlighted({ text, find }: { text: string; find: string }): React.JSX.Element {
  if (!find.trim()) return <>{text}</>;
  return <>{splitHighlight(text, find).map((part, index) => part.match
    ? <mark key={index} className="rounded-sm bg-status-warnBg px-0.5 text-status-warnText">{part.text}</mark>
    : <span key={index}>{part.text}</span>)}</>;
}

/** Grouped-view row: speaker name on its own line above the merged
 *  paragraph, with the start–end range to its right. Cleaner than
 *  inlining everything when the merged text is long. */
const TranscriptGroupRow = memo(function TranscriptGroupRow({
  label,group, active, speakerColor, find, onSeek,
}: {
  find: string;
  group: TranscriptGroup;
  label?:string;
  active: boolean;
  /** Primitive palette color for the group's speaker — see TranscriptLineRow. */
  speakerColor: string;
  onSeek: (seconds: number) => void;
}): React.JSX.Element {
  const showRange = group.endSeconds > group.startSeconds;
  return (
    <button
      onClick={() => onSeek(group.startSeconds)}
      title={`Jump to ${fmtTimestamp(group.startSeconds)}`}
      className={`w-full text-left rounded-md px-3 py-2 mb-2 transition-colors
        ${active
          ? 'bg-brand-indigo/10 ring-1 ring-brand-indigo/30'
          : 'hover:bg-surface-sunken'}`}
    >
      <div className="flex items-baseline gap-2 mb-1">
        <span className="font-semibold" style={{ color: speakerColor }}><Highlighted text={group.speaker} find={find} /></span>
        <span className="font-mono text-[11px] text-ink-muted tabular-nums">
          {fmtTimestamp(group.startSeconds)}
          {showRange && (
            <>
              {' '}
              <span className="opacity-60">–</span>
              {' '}
              {fmtTimestamp(group.endSeconds)}
            </>
          )}
        </span>
      </div>
      {label&&<span className="mn-tag">{label}</span>}
      <div data-correction-line={group.lineIndices[0]} className="text-ink-soft"><Highlighted text={group.text} find={find} /></div>
    </button>
  );
});
