import { useEffect, useRef, useState } from 'react';
import { api } from '../ipc/client';
import { SourcePicker, type PickedSource, type CapturePreset } from './SourcePicker';
import { shortcutMod } from '../lib/shortcut';
import { Icon } from './icons';
import type { RecordingStartInput } from '../App';
import { allowRecordingMic, MIC_PERMISSION_MESSAGE, recordingStartFeedback, RECORDING_ACTIVE_MESSAGE, type RecordingStartFeedback } from '../lib/recording-start-feedback';

export function RecordButton({
  onStarted, groupId, active = true, recordingActive = false,
}: {
  onStarted: (info: { sessionId: string; label: string; startInput: RecordingStartInput }) => void;
  groupId?: string | null;
  active?: boolean;
  recordingActive?: boolean;
}): React.JSX.Element {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [preset, setPreset] = useState<CapturePreset>();
  const [feedback, setFeedback] = useState<RecordingStartFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState<'Microphone' | 'ScreenCapture' | null>(null);
  const pending = useRef(false);
  const permissionRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    if (recordingActive) setPickerOpen(false);
    setFeedback(null);
    const request = new AbortController();
    permissionRequest.current = request;
    return () => request.abort();
  }, [recordingActive]);

  // Listen for the global Cmd+R shortcut dispatched by App.tsx. Toggling
  // the picker (open if closed, close if already open) makes the keystroke
  // both a "start recording" trigger and an "I changed my mind" out, and
  // also wires the shortcut up from any view that mounts the LibraryView.
  useEffect(() => {
    if (!active) return;
    const onToggle = (): void => {
      if (busy) return;
      if (recordingActive) {
        setFeedback({ kind: 'info', message: RECORDING_ACTIVE_MESSAGE });
        return;
      }
      setFeedback(null);
      setPickerOpen((v) => !v);
    };
    window.addEventListener('mn:toggle-record', onToggle);
    return () => window.removeEventListener('mn:toggle-record', onToggle);
  }, [busy, active, recordingActive]);

  async function pick(src: PickedSource): Promise<void> {
    if (pending.current) return;
    if (recordingActive) {
      setFeedback({ kind: 'info', message: RECORDING_ACTIVE_MESSAGE });
      return;
    }
    pending.current = true;
    setBusy(true); setFeedback(null); setPermission(null);
    const input: RecordingStartInput = {
      targetPid: src.targetPid, targetLabel: src.targetLabel, mic: src.mic, groupId: src.groupId, title: src.title,
    };
    try {
      // Ask only for the input requested, and only after explicit Start.
      // macOS prompts for system audio on the first CoreAudio tap.
      const request = permissionRequest.current;
      const allowed = !input.mic || await allowRecordingMic(api.permissions);
      // Another capture can start while the OS is waiting for consent.
      if (request?.signal.aborted) return;
      if (!allowed) {
        setPermission('Microphone');
        setFeedback({ kind: 'error', message: MIC_PERMISSION_MESSAGE });
        return;
      }
      const { sessionId } = await api.recording.start(input) as { sessionId: string };
      setPreset({ targetPid: src.targetPid, targetLabel: src.targetLabel, mic: src.mic });
      setPickerOpen(false);
      onStarted({ sessionId, label: src.targetLabel, startInput: input });
    } catch (e) {
      const failure = await recordingStartFeedback(e, api.recording);
      if (/mic(rophone)? permission/i.test(failure.message)) setPermission('Microphone');
      else if (/audio permission|screen capture/i.test(failure.message)) setPermission('ScreenCapture');
      setFeedback(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => { setFeedback(null); setPickerOpen(true); }}
        disabled={busy || recordingActive}
        title={recordingActive ? RECORDING_ACTIVE_MESSAGE : `Start recording (${shortcutMod()}+R)`}
        className="record-command rounded-xl px-5 py-2 text-sm font-semibold text-white shadow-card disabled:opacity-50 inline-flex items-center gap-2"
      >
        {!busy && <Icon name="record" className="w-3 h-3" />}
        <span>{busy ? 'Starting…' : recordingActive ? 'Recording active' : 'Record'}</span>
        {!busy && !recordingActive && (
          <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/20 text-white/90 hidden sm:inline-block">
            {shortcutMod()}R
          </kbd>
        )}
      </button>
      {pickerOpen && <SourcePicker initialGroupId={groupId} onPick={pick} preset={preset} busy={busy} feedback={feedback} permission={permission}
        onCancel={() => { setPickerOpen(false); setFeedback(null); }} />}
      {!pickerOpen && feedback && <div role={feedback.kind === 'info' ? 'status' : 'alert'} className={`text-xs mt-1 max-w-xs ${feedback.kind === 'info' ? 'text-ink-muted' : 'text-danger'}`}>{feedback.message}</div>}
    </div>
  );
}
