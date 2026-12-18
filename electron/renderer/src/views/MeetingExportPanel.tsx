import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { documentMarkdown, meetingMetadata, presetNotes } from '../../../main/exporters/document-content';
import { EXPORT_TARGETS } from '../../../main/ipc/export-targets';
import { presetIds, presets, type DocumentPreset, type TaskOutcome } from '../../../shared/export';
import { IconLabel } from '../components/icons';
import { ModalShell } from '../components/ModalShell';
import { api } from '../ipc/client';
import { requestNavigation } from '../lib/deep-link';
import { eligibleItems, exportReview, initialSelection, retrySelection } from './export-selection';
import type { MeetingDetail } from './meeting-detail/types';

const destinations = ['pdf', 'markdown', 'google-doc', 'reminders', 'google-tasks'] as const;
type Destination = typeof destinations[number];
type GoogleStatus = Awaited<ReturnType<typeof api.google.authStatus>>;
interface ExportProps {
  meeting: MeetingDetail;
  onReload: () => Promise<void>;
  summaryDraft: string;
  summarySaved: string;
  onSaveDraft: () => Promise<void>;
}

export function MeetingExportPanel(props: ExportProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn-secondary" aria-label="Export" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <IconLabel icon="download">Export</IconLabel>
    </button>
    {open && <ExportDialog key={props.meeting.id} {...props} onClose={() => setOpen(false)} />}
  </>;
}

const preference = 'meetingNotes.documentPreset';
function preferredPreset(): DocumentPreset {
  const saved = localStorage.getItem(preference);
  return presetIds.find(id => id === saved) ?? 'internal';
}

function ExportDialog(props: ExportProps & { onClose: () => void }): React.JSX.Element {
  const [preset, setPreset] = useState(preferredPreset);
  const [preferred, setPreferred] = useState(preferredPreset);
  const [destination, setDestination] = useState<Destination>('pdf');
  const [busy, setBusy] = useState(false);
  return (
    <ModalShell title="Export meeting" onClose={props.onClose} busy={busy} size="xl" className="flex flex-col overflow-hidden">
      <header className="shrink-0 px-5 pt-4 pb-3 border-b border-surface-border">
        <div className="flex items-baseline gap-3">
          <h2 className="font-semibold shrink-0">Export meeting</h2>
          <span className="truncate text-ink-muted text-sm">{props.meeting.title}</span>
        </div>
        <div role="group" aria-label="Destination" className="flex flex-wrap gap-1 mt-3">
          {destinations.map((id) => (
            <button type="button" key={id} disabled={busy} aria-pressed={id === destination} onClick={() => setDestination(id)}
              className={`rounded-md px-3 py-1.5 font-semibold text-[13px] ${id === destination
                ? 'bg-brand-indigo/10 text-brand-indigo' : 'text-ink-muted hover:bg-surface-sunken'}`}>
              {EXPORT_TARGETS[id].label}
            </button>
          ))}
        </div>
      </header>
      <ExportForm key={destination} preset={preset} setPreset={setPreset} preferred={preferred}
        saveDefault={() => { localStorage.setItem(preference, preset); setPreferred(preset); }} {...props} destination={destination} busy={busy} setBusy={setBusy} />
    </ModalShell>
  );
}

function ExportForm({ meeting, summaryDraft, summarySaved, onSaveDraft, onClose, onReload, destination, busy, setBusy, preset, setPreset, preferred, saveDefault }: ExportProps & {
  preset: DocumentPreset; setPreset: (id: DocumentPreset) => void; preferred: DocumentPreset; saveDefault: () => void;
  destination: Destination; busy: boolean; setBusy: (busy: boolean) => void; onClose: () => void;
}): React.JSX.Element {
  const target = EXPORT_TARGETS[destination];
  const personal = target.ownOpenItemsOnly;
  const [useSaved, setUseSaved] = useState(false);
  const dirty = !personal && summaryDraft !== summarySaved;
  const saveFirst = dirty && !useSaved;
  const summary = personal ? undefined : saveFirst ? summaryDraft : dirty ? meeting.summaryMd ?? '' : summarySaved;
  const notes = useMemo(() => presetNotes(summary ?? '', preset), [summary, preset]);
  const [google, setGoogle] = useState<GoogleStatus>();
  const [previous, setPrevious] = useState<TaskOutcome[]>();
  const [connectionError, setConnectionError] = useState('');
  const [checks, setChecks] = useState(0);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [location, setLocation] = useState('');
  const [copied, setCopied] = useState(false);
  const [results, setResults] = useState(new Map<string, TaskOutcome>());
  const [selection, setSelection] = useState<Set<string>>();
  useEffect(() => {
    let active = true;
    async function check(): Promise<void> {
      if (target.requiresGoogle) {
        const status = await api.google.authStatus();
        if (active) setGoogle(status);
      }
      if (destination === 'reminders' || destination === 'google-tasks') {
        const history = await api.export.taskDeliveryHistory(meeting.id, destination);
        if (active) setPrevious(history);
      }
    }
    void check().catch((e: unknown) => { if (active) setConnectionError(String(e)); });
    return () => { active = false; };
  }, [checks, destination, meeting.id, target.requiresGoogle]);

  // Hold the reviewed rows steady across reloads. A later external delivery
  // cannot silently turn a checked, previously unsent item into a resend.
  const [available] = useState(() => eligibleItems(meeting.actionItems, personal));
  const items = !personal && preset === 'decisions' ? [] : available;
  const history = new Map<string, TaskOutcome>();
  if (personal) {
    for (const item of items) {
      if (item.exportedTo.includes(destination)) history.set(item.id, { id: item.id, status: 'sent' });
    }
    for (const outcome of previous ?? []) history.set(outcome.id, outcome);
  }
  const selected = selection ?? (personal || preset === 'internal' ? initialSelection(items, history) : new Set<string>());
  const chosen = items.filter((it) => selected.has(it.id));
  const review = { ...exportReview(meeting.title, summary, chosen, history), preset: personal ? undefined : preset };
  const resendCount = review.resendIds?.length ?? 0;
  const googleBlocked = target.requiresGoogle && (!google?.signedIn ||
    (personal ? google.tasksGranted === false : google.docsGranted === false));
  const identityRequired = personal && !meeting.userIdentified;
  const checking = !connectionError && ((target.requiresGoogle && !google) || (personal && !previous));
  const hasContent = chosen.length > 0 || !!notes;
  const disabled = busy || !!connectionError || checking || googleBlocked || identityRequired || !hasContent;
  const outcomes = [...results.values()];
  const sent = outcomes.filter((item) => item.status === 'sent').length;
  const failed = outcomes.filter((item) => item.status === 'failed').length;
  const uncertain = outcomes.length - sent - failed;
  const attempted = results.size > 0;
  const complete = !!location || (attempted && !chosen.length);
  const action = saveFirst ? 'Save and export' : attempted ? `Retry failed (${chosen.length})`
    : personal ? `${resendCount ? 'Send again' : 'Send'} (${chosen.length})`
    : destination === 'google-doc' ? 'Create Google Doc' : `Export ${target.label}`;

  function toggle(id: string): void {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelection(next);
  }

  async function run(): Promise<void> {
    if (disabled || complete) return;
    setBusy(true);
    setError('');
    setWarning('');
    try {
      let outputPath: string | undefined;
      if (target.kind === 'file') {
        const safeTitle = meeting.title.replace(/[/\\:]/g, '-').trim() || 'meeting';
        const picked = await api.dialog.save({
          defaultPath: `${safeTitle}.${target.extension}`,
          filters: [{ name: target.label, extensions: [target.extension] }],
        });
        if (!picked) return;
        outputPath = picked;
      }
      if (saveFirst) await onSaveDraft();
      const result = await api.export.run(destination, meeting.id, chosen.map((it) => it.id), outputPath, review);
      if (typeof result !== 'string' && 'outcomes' in result) {
        const latest = new Map(results);
        for (const outcome of result.outcomes) latest.set(outcome.id, outcome);
        setResults(latest);
        setSelection(retrySelection(result.outcomes, history));
      } else {
        const path = typeof result === 'string' ? result : result.location;
        setLocation(path);
        if (typeof result !== 'string') setWarning(result.warning);
        if (destination === 'google-doc' && /^https:\/\//.test(path)) {
          try {
            await navigator.clipboard.writeText(path);
            setCopied(true);
          } catch {
            setWarning((text) => `${text} Couldn’t copy the link. Select it below to copy manually.`.trim());
          }
        }
      }
      if (personal || destination === 'google-doc') {
        try { await onReload(); }
        catch { setWarning((text) => `${text} Couldn’t refresh the meeting. Reopen it to see updates.`.trim()); }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function settings(section: 'Organization' | 'Integrations'): void {
    onClose();
    requestNavigation({ kind: 'settings', section });
  }

  return <>
    <div className="min-h-0 overflow-y-auto text-sm">
      <div className="px-5 py-4 space-y-2 text-ink-soft">
        {checking && <p role="status">Checking delivery options…</p>}
        {connectionError && <p role="alert" className="text-danger">Couldn’t verify delivery options. {connectionError}{' '}
          <button className="mn-link" onClick={() => { setConnectionError(''); setChecks(checks + 1); }}>Retry</button></p>}
        {target.requiresGoogle && google && (googleBlocked
          ? <button className="mn-link" onClick={() => settings('Integrations')}>
            {google.signedIn ? `Allow ${target.label} access in Settings` : 'Connect Google in Settings'}</button>
          : <p>Google account · {google.email ?? 'Connected'}</p>)}
        {identityRequired && <button className="mn-link" onClick={() => settings('Organization')}>Choose who you are in Settings to send your tasks</button>}
        {dirty && !location && <div className="flex items-baseline flex-wrap gap-2">
          <strong>{saveFirst ? 'Previewing unsaved edits.' : 'Previewing the last saved version. Your edits will stay in the editor.'}</strong>
          <button disabled={busy} className="mn-link" onClick={() => setUseSaved(!useSaved)}>
            {saveFirst ? 'Use last saved version' : 'Use unsaved edits'}</button>
        </div>}
        {!personal && !location && <div className="flex items-center flex-wrap gap-3">
          <label className="flex gap-2 items-center">Document preset
            <select className="input" aria-label="Document preset" value={preset} disabled={busy}
              onChange={event => { setPreset(event.target.value as DocumentPreset); setSelection(undefined); setError(''); }}>
              {presetIds.map(id => <option key={id} value={id}>{presets[id].title}</option>)}
            </select>
          </label>
          {preferred === preset ? <span className="text-ink-muted">Default</span>
            : <button className="mn-link" disabled={busy} onClick={saveDefault}>Save as default</button>}
        </div>}
        <p className="text-ink-muted text-[13px]">{personal
          ? 'Only your open tasks go to the MeetingNotes list. Notes stay private.'
          : `${presets[preset].includes}${preset === 'customer' || preset === 'executive' ? ' plus any tasks you select' : ''}. Personal notes and transcript are excluded.${preset === 'customer' ? ' Review the wording before sharing.' : ''}`}</p>
        {!hasContent && !checking && !attempted && !identityRequired && <p>{!personal && preset !== 'internal' ? 'No matching sections. Choose another preset or select an available task.' : items.length
          ? 'Select an item to continue.' : personal ? 'No open tasks are assigned to you.' : 'Add a summary or action items before exporting.'}</p>}
      </div>
      <div className={`border-t border-surface-border ${personal || !items.length ? '' : 'grid md:grid-cols-[minmax(17rem,2fr)_3fr]'}`}>
        {items.length > 0 && <section className="px-5 py-4 min-w-0 md:max-h-[48vh] md:overflow-y-auto" aria-label="Action items">
          <div className="flex flex-wrap gap-3 items-baseline mb-2">
            <h3 className="font-semibold mr-auto">{attempted ? 'Delivery results' : `Tasks · ${chosen.length} of ${items.length}`}</h3>
            {!attempted && !location && <>
              <button disabled={busy || checking} className="mn-link" onClick={() => setSelection(personal
                ? initialSelection(items, history) : new Set(items.map((it) => it.id)))}>
                {personal ? 'Select unsent' : 'All'}</button>
              <button disabled={busy || checking} className="mn-link" onClick={() => setSelection(new Set())}>None</button>
            </>}
          </div>
          {items.map((item) => {
            const old = history.get(item.id);
            const result = results.get(item.id);
            if (attempted && !result) return null;
            const details = [item.ownerName, item.dueDate && `Due ${item.dueDate}`, item.status === 'done' && 'Completed'].filter(Boolean);
            return <label key={item.id} className="flex items-start gap-2.5 py-2.5 border-b last:border-0 border-surface-border">
              {!attempted && <input type="checkbox" className="mt-1 accent-brand-indigo" checked={selected.has(item.id)}
                disabled={busy || checking || !!connectionError || !!location} onChange={() => toggle(item.id)} />}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {item.text}
                {!!details.length && <span className="block text-xs text-ink-muted mt-1">{details.join(' · ')}</span>}
                {!result && old && <strong className="block text-xs mt-1 text-status-warnText">
                  {old.status === 'sent' ? 'Already sent' : 'Delivery unconfirmed. Check the destination'} · Select to resend</strong>}
                {result && <span className={`block mt-1 text-[13px] ${result.status === 'sent' && !result.message ? 'text-status-ok' : 'text-status-warnText'}`}>
                  {result.status === 'sent' ? 'Sent' : result.status === 'failed' ? 'Failed' : 'Unconfirmed'}
                  {result.message && ` · ${result.message}`}</span>}
              </span>
            </label>;
          })}
        </section>}
        {!personal && hasContent && <section aria-label="Content preview" tabIndex={0} className="min-w-0 bg-surface-sunken px-5 py-4 md:max-h-[48vh] overflow-auto">
          <h3 className="text-xs font-semibold text-ink-muted mb-3">Content preview</h3>
          {destination === 'markdown' ?
            <pre className="whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]">{documentMarkdown(meeting.title, notes, chosen)}</pre> :
          <article className="prose prose-sm max-w-none text-ink-soft [overflow-wrap:anywhere]">
            {destination === 'pdf' && <span className="text-xs text-ink-muted">{meetingMetadata({
              meetingStartedAt: meeting.startedAt, meetingDurationS: meeting.durationS,
            })}</span>}
            <h1>{meeting.title}</h1>
            {notes && <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
              img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span>,
            }}>{notes}</ReactMarkdown>}
            {chosen.length > 0 && <>
              <h2>Action items</h2>
              <ul>{chosen.map((it) => <li key={it.id}>{it.status === 'done' ? '☑' : '☐'} {it.text}
                {it.ownerName && ` — ${it.ownerName}`}{it.dueDate && ` — due ${it.dueDate}`}</li>)}</ul>
            </>}
          </article>}
        </section>}
      </div>
    </div>
    <footer className="shrink-0 flex gap-3 items-center border-t border-surface-border px-5 py-3 text-[13px]">
      <div className="flex-1 min-w-0 [overflow-wrap:anywhere] max-h-[20vh] overflow-auto">
        {error && <p role="alert" className="text-danger">{error}</p>}
        {!attempted && resendCount > 0 && <p role="alert" className="text-status-warnText">Sending again may create {resendCount} duplicate{resendCount === 1 ? '' : 's'}.</p>}
        {attempted && <p role="status">{sent} sent · {failed} failed · {uncertain} unconfirmed
          {(uncertain > 0 || failed > chosen.length) && '. Reopen Export to review possible duplicates.'}</p>}
        {location && <div role="status" className="select-text">
          <strong>{destination === 'google-doc' ? `Google Doc created${copied ? ' · Link copied' : ''}` : `${target.label} saved`}</strong>
          {destination === 'google-doc' && /^https:\/\//.test(location)
            ? <a href={location} target="_blank" rel="noreferrer" className="mn-link block">{location}</a>
            : <p>{location}</p>}
        </div>}
        {warning && <p role="alert" className="text-status-warnText">{warning}</p>}
      </div>
      <button type="button" disabled={busy} onClick={onClose} className="btn-secondary !px-3 !py-2">
        {attempted || location ? 'Close' : 'Cancel'}</button>
      {!complete && <button type="button" disabled={disabled} onClick={() => void run()} className="btn-primary px-4 py-2">
        {busy ? 'Working…' : action}</button>}
    </footer>
  </>;
}
