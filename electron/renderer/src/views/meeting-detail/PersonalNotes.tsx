import { useEffect, useState } from 'react';
import {useDraftBackup} from './hooks/useDraftBackup';
import { api } from '../../ipc/client';

export function PersonalNotes({ meetingId, initialText, recovery, active, onDirty }: {
  meetingId: string;
  initialText: string;
  recovery?:{baseline:string;body:string};
  active: boolean;
  onDirty: (dirty: boolean) => void;
}): React.JSX.Element | null {
  const restore=recovery && recovery.body!==initialText;
  const [saved, setSaved] = useState(restore?recovery.baseline:initialText);
  const [draft, setDraft] = useState(restore?recovery.body:initialText);
  const backupError=useDraftBackup(meetingId,'personal',saved,draft);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState(restore?'Recovered unsaved notes':'');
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
      setFeedback(result.saved ? 'Saved' : 'These notes changed in another window. Review the saved text before saving your edits.');
    } catch (error) {
      setFeedback(`Couldn’t save notes. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(false);
    }
  }

  // Stay mounted across tab switches and stage refreshes to preserve the draft.
  if (!active) return null;
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (dirty && !saving) void save(); }}>
      <label htmlFor="personal-notes" className="text-sm font-semibold text-ink">My notes</label>
      <textarea id="personal-notes" className="input mt-2 w-full resize-y" rows={5} maxLength={100000}
        placeholder="Jot down a reminder or follow-up…" value={draft} readOnly={saving} onKeyDown={event=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(dirty&&!saving)void save();}}}
        onChange={(event) => { setDraft(event.target.value); if (!conflict) setFeedback(''); }} />
      {conflict && <div className="mt-2 rounded-lg border border-surface-border p-3 text-sm">
        <p className="font-semibold">Currently saved</p>
        <p className="whitespace-pre-wrap break-words">{saved || '(empty)'}</p>
        <button type="button" className="btn-secondary mt-2" disabled={saving}
          onClick={() => { setDraft(saved); setConflict(false); setFeedback(''); }}>Use saved text</button>
      </div>}
      <div className="mt-2 flex items-center gap-3">
        <button type="submit" className="btn-primary" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save notes'}
        </button>
        <span role="status" className="text-xs text-ink-muted">{backupError || feedback || (dirty ? 'Unsaved edits' : '')}</span>
      </div>
    </form>
  );
}
