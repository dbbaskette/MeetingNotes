import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { api } from '../ipc/client';
import { speakerFill } from '../theme/tokens';
import { SamplePlayer } from '../components/SamplePlayer';
import { partitionSpeakerReview, speakerReviewLayout } from '../lib/speaker-review-layout';
import { SPEAKER_AUTO_MATCH, suggestedMatch } from '../../../shared/speaker-matching';
import type { MeetingDetail } from './MeetingDetailView';

function MiniSpinner(): React.JSX.Element {
  return <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 animate-spin" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
    <path d="M8 2a6 6 0 1 1-6 6" opacity="0.9" />
  </svg>;
}

interface RosterEntry { id: string; displayName: string; }
type VoiceReview = Awaited<ReturnType<typeof api.speakers.review>>[number];

/** Named voices beyond this many fold into a single "N named voices" row. */
const NAMED_VOICES_SHOWN = 4;

export function SpeakersPanel({
  meeting, onReload, compact = false,
}: {
  meeting: MeetingDetail;
  onReload: () => Promise<void>;
  compact?: boolean;
}): React.JSX.Element {
  const [roster, setRoster] = useState<RosterEntry[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  // Bump on every assign/unlink so the roster dropdown re-fetches (newly-
  // created entries appear immediately).
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkRosterId, setBulkRosterId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<VoiceReview[]>([]);
  useEffect(() => {
    let alive = true;
    void api.speakers.review(meeting.id).then(rows => { if (alive) setReviews(rows); }).catch(() => { if (alive) setReviews([]); });
    return () => { alive = false; };
  }, [meeting.id, version]);

  useEffect(() => {
    void (async () => {
      const list = (await api.speakers.list()) as { id: string; displayName: string }[];
      setRoster(list);
    })().catch(error => setBulkError((error as Error).message));
  }, [version]);

  async function reloadMeeting(): Promise<void> {
    // Re-fetch roster (new entries may have been created) AND the meeting
    // detail (so the assigned name shows up immediately without waiting on
    // the parent's polling, which may have stopped after 'done').
    setVersion((v) => v + 1);
    await onReload();
  }

  const selectedImpact = meeting.speakers
    .filter((speaker) => selected.has(speaker.localLabel))
    .reduce((sum, speaker) => sum + (speaker.lineCount ?? 0), 0);
  const groupedSpeakers = useMemo(
    () => partitionSpeakerReview(meeting.speakers.map((speaker, colorIdx) => ({ ...speaker, colorIdx }))),
    [meeting.speakers],
  );
  const reviewRows = compact ? groupedSpeakers.needsReview.slice(0, 3) : groupedSpeakers.needsReview;
  // A long list of voices that need nothing from the user pushes Export out of
  // view. Past a few, fold them into one row; voices needing review always
  // stay expanded above it (#252).
  const [showNamed, setShowNamed] = useState(false);
  const collapseNamed = !compact && !showNamed && groupedSpeakers.rest.length > NAMED_VOICES_SHOWN;
  const namedPreview = groupedSpeakers.rest.map((sp) => sp.displayName ?? sp.localLabel).join(', ');
  const [showBrief, setShowBrief] = useState(false);
  // A person already named in this meeting is never offered for a second voice.
  const takenRosterIds = useMemo(
    () => new Set(meeting.speakers.flatMap((speaker) => (speaker.rosterId ? [speaker.rosterId] : []))),
    [meeting.speakers],
  );
  const renderRow = (sp: (typeof groupedSpeakers.rest)[number]): React.JSX.Element => (
    <SpeakerRow
      key={sp.localLabel}
      meetingId={meeting.id}
      localLabel={sp.localLabel}
      displayName={sp.displayName}
      rosterId={sp.rosterId}
      confidence={sp.confidence}
      reviewState={sp.state}
      review={reviews.find(review => review.label === sp.localLabel)}
      takenRosterIds={takenRosterIds}
      needsReview={sp.needsReview}
      durationS={sp.durationS}
      lineCount={sp.lineCount}
      colorIdx={sp.colorIdx}
      roster={roster}
      isOpen={expanded === sp.localLabel}
      onToggle={() => setExpanded((prev) => (prev === sp.localLabel ? null : sp.localLabel))}
      onChanged={reloadMeeting}
      selectable={sp.needsReview ?? false}
      selected={selected.has(sp.localLabel)}
      onSelect={() => toggleSelected(sp.localLabel)}
    />
  );
  function toggleSelected(label: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(label)) next.delete(label); else next.add(label);
      return next;
    });
  }
  async function bulkAssign(): Promise<void> {
    if (!bulkRosterId || selected.size === 0) return;
    setBulkBusy(true); setBulkError(null);
    try {
      await api.speakers.assignBulk({ meetingId: meeting.id, localLabels: [...selected], rosterId: bulkRosterId });
      setSelected(new Set());
      setBulkRosterId('');
      await reloadMeeting();
    } catch (error) {
      setBulkError((error as Error).message);
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between">
        <div className="text-sm text-ink-muted font-semibold">Speakers</div>
        {meeting.speakers.length > 0 && (
          <div className="text-[10px] text-ink-muted tabular-nums">
            {meeting.speakers.filter((sp) => sp.rosterId).length}/{meeting.speakers.length} named
            {meeting.speakers.some(sp => sp.assignmentSource === 'automatic') && <span className="block text-brand-indigo">
              {meeting.speakers.filter(sp => sp.assignmentSource === 'automatic').length} auto-matched
            </span>}
          </div>
        )}
      </div>

      {meeting.speakers.length === 0 && (
        <div className="text-xs text-ink-muted italic">
          No speakers yet. Available after diarize + identify.
        </div>
      )}

      {selected.size > 0 && (
        <div className="rounded-lg border border-brand-indigo/30 bg-brand-indigo/5 p-2 space-y-1.5">
          <div className="text-[11px] font-medium text-ink">
            {selected.size} voice{selected.size === 1 ? '' : 's'} selected · {selectedImpact} transcript line{selectedImpact === 1 ? '' : 's'} will change
          </div>
          <div className="flex gap-1.5">
            <select
              aria-label="Assign the selected speakers to"
              value={bulkRosterId}
              disabled={bulkBusy}
              onChange={(event) => setBulkRosterId(event.target.value)}
              className="min-w-0 flex-1 text-xs border border-surface-border rounded-md bg-surface px-2 py-1"
            >
              <option value="">Assign all to…</option>
              {roster.map((entry) => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}
            </select>
            <button
              disabled={!bulkRosterId || bulkBusy}
              onClick={() => void bulkAssign()}
              className="text-xs font-semibold px-2.5 py-1 rounded-md bg-brand-solid text-white disabled:opacity-40"
            >
              {bulkBusy ? 'Assigning…' : 'Assign'}
            </button>
          </div>
          {bulkError && <div className="text-[11px] text-danger">{bulkError}</div>}
        </div>
      )}

      <div className="space-y-1.5">
        {groupedSpeakers.needsReview.length > 0 && groupedSpeakers.rest.length > 0 && (
          <div className="text-[10px] uppercase tracking-wider font-semibold text-ink-muted">Needs review</div>
        )}
        {reviewRows.map(renderRow)}
        {!compact && groupedSpeakers.rest.length > 0 && groupedSpeakers.needsReview.length > 0 && (
          <div className="text-[10px] uppercase tracking-wider font-semibold text-ink-muted pt-1">Named</div>
        )}
        {collapseNamed && (
          <button
            type="button"
            aria-expanded={false}
            onClick={() => setShowNamed(true)}
            className="w-full text-left rounded-lg border border-surface-border px-3 py-2 text-xs text-ink-soft hover:border-brand-indigo/50 transition"
          >
            <span className="font-semibold text-ink">{groupedSpeakers.rest.length} named voices</span>
            <span className="block truncate text-ink-muted">{namedPreview}</span>
            <span className="text-brand-indigo font-medium">Show all</span>
          </button>
        )}
        {!compact && !collapseNamed && groupedSpeakers.rest.map(renderRow)}
        {/* The expansion used to be one-way, pushing Export far down the rail. */}
        {!compact && showNamed && groupedSpeakers.rest.length > NAMED_VOICES_SHOWN && (
          <button type="button" aria-expanded={true} onClick={() => setShowNamed(false)}
            className="text-xs font-medium text-brand-indigo hover:underline">Show fewer</button>
        )}
        {/* Voices heard for only a few seconds: often a chime or a goodbye,
            sometimes a real person. They never hold the meeting for review,
            and stay one click away for naming. */}
        {!compact && groupedSpeakers.brief.length > 0 && (
          <button
            type="button"
            aria-expanded={showBrief}
            aria-controls="brief-voices"
            onClick={() => setShowBrief((value) => !value)}
            className="w-full text-left rounded-lg border border-surface-border px-3 py-2 text-xs text-ink-soft hover:border-brand-indigo/50 transition"
          >
            <span className="font-semibold text-ink">{groupedSpeakers.brief.length} brief voice{groupedSpeakers.brief.length === 1 ? '' : 's'}</span>
            <span className="block text-ink-muted">Under {SPEAKER_AUTO_MATCH.briefVoiceS} seconds of speech each. No review needed.</span>
            <span className="text-brand-indigo font-medium">{showBrief ? 'Hide' : 'Show'}</span>
          </button>
        )}
        {!compact && showBrief && <div id="brief-voices" className="space-y-1.5">{groupedSpeakers.brief.map(renderRow)}</div>}
      </div>
      {compact && <a href="#meeting-speakers" className="inline-block text-xs font-semibold text-brand-indigo underline"
        onClick={(event) => {
          // The rail may be collapsed (and hidden), in which case the anchor
          // has nothing to scroll to. Ask the page to open it first (#298).
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('mn:open-speaker-review'));
        }}>Open full speaker review{groupedSpeakers.needsReview.length > 3 ? ` (${groupedSpeakers.needsReview.length - 3} more need review)` : ''}</a>}
      {bulkError && !selected.size && <p role="alert" className="text-xs text-danger">Could not load speaker roster: {bulkError}</p>}
    </div>
  );
}

function SpeakerRow({
  meetingId, localLabel, displayName, rosterId, colorIdx, roster,
  confidence, reviewState, needsReview, durationS, lineCount, review, takenRosterIds,
  isOpen, onToggle, onChanged, selectable, selected, onSelect,
}: {
  meetingId: string;
  localLabel: string;
  displayName: string | null;
  rosterId: string | null;
  confidence: number | null;
  review?: VoiceReview;
  takenRosterIds: ReadonlySet<string>;
  reviewState?: 'unknown' | 'probable' | 'confirmed' | 'automatic';
  needsReview?: boolean;
  durationS?: number;
  lineCount?: number;
  colorIdx: number;
  roster: RosterEntry[];
  isOpen: boolean;
  onToggle: () => void;
  onChanged: () => void;
  selectable: boolean;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const named = rosterId !== null;
  const color = speakerFill(colorIdx);
  const layout = speakerReviewLayout();
  // One clear best guess is offered on the row itself, so a likely name is
  // a single click instead of open, listen, pick.
  const best = named ? null : suggestedMatch((review?.suggestions ?? []).filter((s) => s.scoreKind === 'similarity'));
  const suggestion = best && !takenRosterIds.has(best.id) ? best : null;
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  async function confirmSuggestion(): Promise<void> {
    if (!suggestion) return;
    setConfirming(true); setConfirmError(null);
    try {
      await api.speakers.assign({ meetingId, localLabel, mode: 'existing', rosterId: suggestion.id });
      onChanged();
    } catch (e) { setConfirmError((e as Error).message); }
    finally { setConfirming(false); }
  }

  return (
    <div
      className={`
        rounded-lg text-xs transition-colors
        ${named ? 'bg-surface-sunken' : 'bg-status-warnBg border border-dashed border-status-warn'}
        ${isOpen ? 'ring-2 ring-brand-indigo/40' : ''}
      `}
    >
      <div className="flex items-center">
        {selectable && (
          <input
            type="checkbox" checked={selected} onChange={onSelect}
            aria-label={`Select ${displayName ?? localLabel} for bulk assignment`}
            className="ml-2 accent-brand-indigo"
          />
        )}
        <button
          onClick={onToggle}
          className={layout.button}
          aria-expanded={isOpen}
        >
        <div
          className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
          style={{ background: color }}
        >
          {(displayName?.[0] ?? localLabel.replace('SPEAKER_', '').slice(-1) ?? '?').toUpperCase()}
        </div>
        <div className={layout.details}>
          <div className="font-semibold truncate">{displayName ?? localLabel}</div>
          {durationS !== undefined && lineCount !== undefined && <div className="text-[10px] text-ink-muted truncate">
            {named ? `${localLabel} · ` : ''}{fmtSec(durationS)} speaking · {lineCount} line{lineCount === 1 ? '' : 's'}
          </div>}
          {reviewState !== undefined && <div className={layout.status}>
            <span className={`max-w-full text-[10px] px-1.5 py-0.5 rounded-full ${
              reviewState === 'confirmed' ? 'bg-status-okBg text-status-ok'
                : reviewState === 'probable' || reviewState === 'automatic' ? 'bg-brand-indigo/10 text-brand-indigo'
                  : 'bg-status-warnBg text-status-warnText'
            }`}>
              {reviewState === 'confirmed' ? 'Confirmed'
                : reviewState === 'automatic' ? `Auto-matched · similarity ${(confidence ?? 0).toFixed(2)}`
                : reviewState === 'probable' ? `Probably ${displayName ?? ''} ${Math.round((confidence ?? 0) * 100)}%`
                  : 'Unknown'}
            </span>
            {needsReview && <span className="text-[10px] text-status-warnText font-semibold">Needs review</span>}
          </div>}
        </div>
        <svg
          viewBox="0 0 16 16"
          className={`w-3 h-3 text-ink-muted shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        >
          <path d="M3 6l5 5 5-5" />
        </svg>
        </button>
      </div>
      {suggestion && !isOpen && (
        <div className="flex flex-wrap items-center gap-2 px-2 pb-2 pl-10">
          <span className="min-w-0 truncate text-[11px] text-ink-soft">Sounds like <span className="font-semibold text-ink">{suggestion.displayName}</span> · similarity {suggestion.confidence.toFixed(2)}</span>
          <button type="button" disabled={confirming} onClick={() => void confirmSuggestion()}
            aria-label={`Confirm ${localLabel} is ${suggestion.displayName}`}
            className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-brand-solid text-white disabled:opacity-40">
            {confirming ? 'Confirming…' : 'Confirm'}
          </button>
          {confirmError && <span role="alert" className="basis-full text-[11px] text-danger">{confirmError}</span>}
        </div>
      )}
      {isOpen && (
        <SpeakerEditor
          meetingId={meetingId}
          localLabel={localLabel}
          rosterId={rosterId}
          automatic={reviewState === 'automatic'}
          review={review}
          roster={roster}
          lineCount={lineCount}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function SpeakerEditor({
  meetingId, localLabel, rosterId, roster, lineCount, onChanged, automatic = false, review,
}: {
  meetingId: string;
  localLabel: string;
  rosterId: string | null;
  automatic?: boolean;
  review?: VoiceReview;
  roster: RosterEntry[];
  lineCount?: number;
  onChanged: () => void;
}): React.JSX.Element {
  const [sample, setSample] = useState<{ dataUri: string; startS: number; endS: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggestions = review?.suggestions ?? [];
  // Attendee names from the calendar invite (#253). Offered only: a voice is
  // named when the user picks one, never automatically.
  const calendarNames = (review?.calendarSuggestions ?? []).filter((c) => !c.rosterId || c.rosterId !== rosterId);
  const [pendingAssignment, setPendingAssignment] = useState<{ rid: string; impact: string } | null>(null);

  // Lazy-load the sample the first time the row expands; keeps Library scroll
  // snappy when the user is just browsing through 10 speakers without playing.
  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const s = await api.speakers.sample(meetingId, localLabel);
        if (!alive) return;
        setSample(s ?? null);
        if (!s) setError('No clip available — speaker has no segments long enough.');
      } catch (e) {
        if (!alive) return;
        setError((e as Error).message);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [meetingId, localLabel]);


  async function assignExisting(rid: string, confirmed = false): Promise<void> {
    const impact = lineCount === undefined ? 'Transcript lines for this voice will change.'
      : `${lineCount} transcript line${lineCount === 1 ? '' : 's'} will change.`;
    if (rosterId && rid !== rosterId && !confirmed) { setPendingAssignment({ rid, impact }); return; }
    setBusy(true); setError(null);
    try {
      await api.speakers.assign({ meetingId, localLabel, mode: 'existing', rosterId: rid });
      setPendingAssignment(null);
      onChanged();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function createNamed(name: string): Promise<boolean> {
    setBusy(true); setError(null);
    try {
      await api.speakers.assign({ meetingId, localLabel, mode: 'new', displayName: name });
      onChanged();
      return true;
    } catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  }

  async function createNew(): Promise<void> {
    const name = newName.trim();
    if (!name) return;
    if (await createNamed(name)) setNewName('');
  }

  /** A calendar name reuses the saved speaker of that name, if there is one. */
  async function assignCalendarName(candidate: { displayName: string; rosterId: string | null }): Promise<void> {
    if (candidate.rosterId) await assignExisting(candidate.rosterId);
    else await createNamed(candidate.displayName);
  }

  async function unlink(): Promise<void> {
    setBusy(true); setError(null);
    try {
      await api.speakers.unlink(meetingId, localLabel);
      onChanged();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  // Narrow the roster dropdown options to not include the currently-linked
  // entry (it'd be a no-op) so the user always sees actionable choices.
  const assignableRoster = roster.filter((r) => r.id !== rosterId);

  return (
    <div className="border-t border-surface-border px-2 py-2 space-y-2">
      {automatic && rosterId && <div className="space-y-1">
        <p className="text-[11px] text-ink-muted">This name was matched automatically and has not trained the voiceprint. Listen before confirming, or assign a different person below.</p>
        <button disabled={busy} onClick={() => void assignExisting(rosterId)}
          className="text-xs text-brand-indigo font-semibold disabled:opacity-40">Confirm this voice</button>
      </div>}
      {/* Audio player */}
      {loading && (
        <div className="text-[11px] text-ink-muted italic flex items-center gap-1.5">
          <MiniSpinner /> Loading sample…
        </div>
      )}
      {sample && (
        <SamplePlayer src={sample.dataUri} label={`voice sample for ${localLabel}`} />
      )}
      {sample && (
        <div className="text-[10px] text-ink-muted tabular-nums">
          Clip from {fmtSec(sample.startS)} – {fmtSec(sample.endS)} ({(sample.endS - sample.startS).toFixed(1)}s)
        </div>
      )}

      {/* Confidence-ranked guesses computed from the same voice-embedding
          match the auto-linker uses — tap one to confirm instead of typing
          a name from scratch. Excludes whichever entry is already linked. */}
      {!rosterId && review?.reason && <p className="text-xs text-ink-muted" role="status">{review.reason}</p>}
      {suggestions.filter((sug) => sug.id !== rosterId).length > 0 && (
        <div>
          <div className="text-[10px] font-bold text-ink-muted uppercase mb-1">Might be</div>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.filter((sug) => sug.id !== rosterId).map((sug) => (
              <button
                key={sug.id}
                disabled={busy}
                onClick={() => void assignExisting(sug.id)}
                className="text-[11px] font-medium px-2 py-1 rounded-full bg-brand-indigo/10 text-brand-indigo
                           hover:bg-brand-indigo/20 disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                {sug.displayName} ({sug.scoreKind === 'similarity' ? `similarity ${sug.confidence.toFixed(2)} · confirm` : `${Math.round(sug.confidence * 100)}%`})
              </button>
            ))}
          </div>
        </div>
      )}

      {calendarNames.length > 0 && (
        <div>
          <div className="text-[10px] font-bold text-ink-muted uppercase mb-1">From the calendar invite</div>
          <div className="flex flex-wrap gap-1.5">
            {calendarNames.map((candidate) => (
              <button
                key={candidate.displayName}
                disabled={busy}
                onClick={() => void assignCalendarName(candidate)}
                aria-label={`Name this voice ${candidate.displayName}, from the calendar invite`}
                className="text-[11px] font-medium px-2 py-1 rounded-full border border-surface-border bg-surface text-ink
                           hover:bg-surface-sunken disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                {candidate.displayName}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Assign to existing roster entry */}
      {assignableRoster.length > 0 && (
        <div>
          <div className="text-[10px] font-bold text-ink-muted uppercase mb-1">Assign to</div>
          <select
            aria-label={`Assign ${localLabel} to a saved speaker`}
            disabled={busy}
            value=""
            onChange={(e) => {
              if (e.target.value) void assignExisting(e.target.value);
              e.target.value = '';
            }}
            className="w-full text-xs border border-surface-border rounded-md bg-surface px-2 py-1
                       focus:outline-none focus:border-brand-indigo"
          >
            <option value="">— pick a known speaker —</option>
            {assignableRoster.map((r) => (
              <option key={r.id} value={r.id}>{r.displayName}</option>
            ))}
          </select>
        </div>
      )}

      {/* Create a new roster entry */}
      <div>
        <div className="text-[10px] font-bold text-ink-muted uppercase mb-1">Or add new</div>
        <div className="flex gap-1.5">
          <input
            aria-label={`New speaker name for ${localLabel}`}
            disabled={busy}
            value={newName}
            placeholder="Full name"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void createNew(); }}
            className="flex-1 text-xs border border-surface-border rounded-md bg-surface px-2 py-1
                       focus:outline-none focus:border-brand-indigo placeholder:text-ink-muted"
          />
          <button
            disabled={busy || newName.trim().length === 0}
            onClick={createNew}
            className="text-xs font-semibold px-2.5 py-1 rounded-md bg-brand-solid text-white
                       disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand-solid/90 transition"
          >
            Save
          </button>
        </div>
      </div>

      {rosterId !== null && (
        <button
          disabled={busy}
          onClick={unlink}
          className="text-[11px] text-ink-muted hover:text-danger transition underline decoration-dotted"
        >
          Unassign
        </button>
      )}

      {pendingAssignment && <ConfirmDialog
        open title="Reassign this voice?" body={pendingAssignment.impact}
        confirmLabel="Reassign" busy={busy}
        onCancel={() => setPendingAssignment(null)}
        onConfirm={() => void assignExisting(pendingAssignment.rid, true)}
      />}
      {error && <div className="text-[11px] text-danger">{error}</div>}
    </div>
  );
}

function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}
