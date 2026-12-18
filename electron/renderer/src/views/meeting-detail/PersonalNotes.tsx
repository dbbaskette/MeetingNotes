import { usePlaybackTime, type PlaybackClock } from '../../lib/playback-clock';
import { stamp } from '../../../../shared/meeting-insights';
import { useToast } from '../../components/Toasts';
import { useEffect, useRef, useState } from 'react';
import { useDraftBackup } from './hooks/useDraftBackup';
import { api } from '../../ipc/client';

export function PersonalNotes({
  meetingId,
  initialText,
  recovery,
  active,
  onDirty,
  clock,
  onSeek,
  onReload,
}: {
  meetingId: string;
  initialText: string;
  recovery?: { baseline: string; body: string };
  active: boolean;
  clock: PlaybackClock;
  onSeek: (seconds: number) => void;
  onReload: () => void;
  onDirty: (dirty: boolean) => void;
}): React.JSX.Element | null {
  const area = useRef<HTMLTextAreaElement>(null);
  const toast = useToast();
  const [task, setTask] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const restore = recovery && recovery.body !== initialText;
  const [saved, setSaved] = useState(restore ? recovery.baseline : initialText);
  const [draft, setDraft] = useState(restore ? recovery.body : initialText);
  const backupError = useDraftBackup(meetingId, 'personal', saved, draft);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState(restore ? 'Recovered unsaved notes' : '');
  const dirty = draft !== saved;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  async function save(): Promise<void> {
    setSaving(true);
    try {
      const result = await api.meetings.savePersonalNotes(meetingId, saved, draft);
      setSaved(result.text);
      setConflict(!result.saved);
      setFeedback(
        result.saved
          ? 'Saved'
          : 'These notes changed in another window. Review the saved text before saving your edits.',
      );
    } catch (error) {
      setFeedback(`Couldn’t save notes. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(false);
    }
  }

  // Stay mounted across tab switches and stage refreshes to preserve the draft.
  if (!active) return null;
  return (
    <form
      className="personal-notes"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !saving) void save();
      }}
    >
      <label htmlFor="personal-notes" className="text-sm font-semibold text-ink">
        Private notes
      </label>
      <p className="mn-help">
        Private to this library. Only text you explicitly turn into a task joins the shared action list.
      </p>
      <textarea
        ref={area}
        id="personal-notes"
        className="input mt-2 w-full resize-y"
        rows={5}
        maxLength={100000}
        placeholder="Jot down a reminder or follow-up…"
        value={draft}
        readOnly={saving}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (dirty && !saving) void save();
          }
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          if (!conflict) setFeedback('');
        }}
      />
      <div className="flex flex-wrap my-2 gap-2">
        <button
          type="button"
          className="btn-secondary"
          disabled={saving || draft.length > 99980}
          onClick={() => {
            const el = area.current!;
            const at = el.selectionStart;
            const tag = '[' + stamp(clock.get()) + '] ';
            setDraft(draft.slice(0, at) + tag + draft.slice(at));
            requestAnimationFrame(() => {
              el.focus();
              el.setSelectionRange(at + tag.length, at + tag.length);
            });
          }}
        >
          Insert <CurrentTime clock={clock} />
        </button>
        <button
          type="button"
          disabled={!draft.trim()}
          className="btn-secondary"
          onClick={() => {
            const el = area.current!;
            const selection = draft.slice(el.selectionStart, el.selectionEnd);
            const line =
              draft.slice(0, el.selectionStart).split('\n').pop()! +
              draft.slice(el.selectionStart).split('\n')[0]!;
            setTask((selection || line).replace(/^\[[\d:]+\]\s*/, '').trim());
          }}
        >
          Make task from selection
        </button>
      </div>
      <div className="flex flex-wrap gap-3">
        {[...draft.matchAll(/\[(?:(\d+):)?(\d{1,2}):([0-5]\d)\]/g)].map((hit) => (
          <button
            type="button"
            key={hit.index}
            className="mn-link"
            onClick={() => onSeek(Number(hit[1] ?? 0) * 3600 + Number(hit[2]) * 60 + Number(hit[3]))}
          >
            ▶ {hit[0]}
          </button>
        ))}
      </div>
      {task !== null && (
        <div className="mn-decision my-3">
          <label className="text-sm">
            New action item · visible in shared exports
            <input
              aria-label="New action item"
              className="input my-2"
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn-primary"
            disabled={adding || !task.trim()}
            onClick={async () => {
              setAdding(true);
              try {
                await api.actionItems.create(meetingId, { text: task.trim() });
                setTask(null);
                onReload();
                toast.show({ message: 'Added to Actions', durationMs: 3000 });
              } catch (error) {
                setFeedback(String(error));
              } finally {
                setAdding(false);
              }
            }}
          >
            Create task
          </button>{' '}
          <button type="button" className="btn-secondary" disabled={adding} onClick={() => setTask(null)}>
            Cancel
          </button>
        </div>
      )}
      {conflict && (
        <div className="mt-2 rounded-lg border border-surface-border p-3 text-sm">
          <p className="font-semibold">Currently saved</p>
          <p className="whitespace-pre-wrap break-words">{saved || '(empty)'}</p>
          <button
            type="button"
            className="btn-secondary mt-2"
            disabled={saving}
            onClick={() => {
              setDraft(saved);
              setConflict(false);
              setFeedback('');
            }}
          >
            Use saved text
          </button>
        </div>
      )}
      <div className="mt-2 flex items-center gap-3">
        <button type="submit" className="btn-primary min-w-24 shrink-0" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save notes'}
        </button>
        <span role="status" className="min-w-0 break-words text-xs text-ink-muted">
          {backupError || feedback || (dirty ? 'Unsaved edits' : '')}
        </span>
      </div>
    </form>
  );
}

function CurrentTime({ clock }: { clock: PlaybackClock }) {
  return <>{stamp(usePlaybackTime(clock))}</>;
}
