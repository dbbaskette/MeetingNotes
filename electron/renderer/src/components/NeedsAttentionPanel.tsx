import { useMemo, useState } from 'react';
import { api } from '../ipc/client';
import { buildNeedsAttention, capAttentionGroups, ATTENTION_GROUP_CAP } from '../lib/needs-attention';
import { RecoveryRow } from './RecoveryRow';
import { formatBytes, formatRecordedAt, type RecoveryFileInput } from '../lib/recovery-files';
import { attentionSummary, readAttentionCollapsed, saveAttentionCollapsed } from '../lib/attention-summary';
import { Expandable } from './motion/Expandable';
import { requestNavigation } from '../lib/deep-link';
import type { ObsidianAttention } from '../lib/obsidian-attention';

export interface RecoveryInboxItem {
  id: string;
  targetLabel: string;
  startedAt: string;
  outputPath: string;
  status: string;
  reason: 'not-indexed' | 'microphone-only' | 'system-only' | 'unreadable';
  durationS: number | null;
  sizeBytes: number;
  canRecover: boolean;
  canTrim: boolean;
  files: RecoveryFileInput[];
}

interface AttentionMeeting {
  id: string;
  title: string;
  status: string;
  pipelineStage: string;
  startedAt: string | null;
  /** Finished meetings with voices left to name list under "Voices to name". */
  unidentifiedCount?: number;
}

export function NeedsAttentionPanel({
  meetings, recovery, error, onRetry, onOpen, onChanged, sync, compact = false,
}: {
  /** Obsidian sync needs the user (vault unavailable, notes paused by an external edit). */
  sync?: ObsidianAttention | null;
  compact?: boolean;
  meetings: AttentionMeeting[];
  recovery: RecoveryInboxItem[];
  error?: string | null;
  onRetry?: () => void;
  onOpen: (id: string) => void;
  onChanged: () => void | Promise<void>;
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const [collapsedChoice, setCollapsedChoice] = useState(() => readAttentionCollapsed(undefined, compact));
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const allGroups = useMemo(() => buildNeedsAttention({ meetings, recovery, nowMs: Date.now() }), [meetings, recovery]);
  const groups = useMemo(
    () => expanded ? allGroups.map(group => {
      const start = Math.min(limits[group.kind] ?? 0, Math.max(0, Math.floor((group.items.length - 1) / 20) * 20));
      return { ...group, items: group.items.slice(start, start + 20), totalCount: group.items.length, hiddenCount: Math.max(0, group.items.length - start - 20) };
    })
      : capAttentionGroups(allGroups, ATTENTION_GROUP_CAP),
    [allGroups, expanded, limits],
  );
  if (groups.length === 0 && !error && !sync) return null;

  // A failed refresh or action is never hidden behind a collapsed inbox.
  const collapsed = collapsedChoice && !error && !actionError;
  const toggleCollapsed = (): void => {
    const next = !collapsed;
    setCollapsedChoice(next);
    saveAttentionCollapsed(next);
  };
  const total = allGroups.reduce((n, group) => n + group.items.length, 0) + (sync?.count ?? 0);
  const digest = [attentionSummary(allGroups.map(group => ({ label: group.label, totalCount: group.items.length }))),
    sync ? 'Obsidian sync' : ''].filter(Boolean).join(' · ');
  const recoveryById = new Map(recovery.map((item) => [item.id, item]));
  async function primaryAction(kind: string, id: string): Promise<void> {
    if (busy) return;
    setBusy(id); setActionError(null);
    try {
    if (kind === 'pending') {
      await api.meetings.start(id);
      await onChanged();
      return;
    }
    onOpen(id);
    } catch (error) { setActionError((error as Error).message); }
    finally { setBusy(null); }
  }

  return (
    <section className="shrink-0 mb-5 rounded-xl border border-status-warn/30 bg-status-warnBg/40 overflow-hidden">
      <div className={`flex items-center gap-2 px-4 py-3 ${collapsed ? '' : 'border-b border-status-warn/20'}`}>
        <h2 className="shrink-0 text-sm font-semibold text-ink">
          <button type="button" aria-expanded={!collapsed} aria-controls="attention-body" title={collapsed ? digest : undefined} onClick={toggleCollapsed}
            className="flex min-w-0 items-center gap-2 rounded-md -mx-1 px-1 py-0.5 hover:bg-status-warn/10">
            <svg viewBox="0 0 16 16" aria-hidden="true" className={`w-3 h-3 shrink-0 text-ink-muted transition-transform ${collapsed ? '' : 'rotate-90'}`}
              fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 4l4 4-4 4" /></svg>
            <span className="w-2 h-2 shrink-0 rounded-full bg-status-warn" />
            <span className="shrink-0">Needs attention</span>
            <span className="shrink-0 text-xs font-normal text-ink-muted">{total}</span>
          </button>
        </h2>
        {collapsed
          ? <span className={compact ? 'sr-only' : 'min-w-0 truncate text-xs text-ink-muted'}>{digest}</span>
          : <button type="button" aria-expanded={expanded} aria-controls="attention-items" className="ml-auto text-xs font-semibold underline"
            onClick={() => { setExpanded(!expanded); setLimits({}); }}>{expanded ? 'Show compact inbox' : 'View all'}</button>}
      </div>
      <Expandable open={!collapsed} id="attention-body">
      {error && (
        <div role="alert" className="px-4 py-2.5 text-xs text-danger border-b border-status-warn/20">
          Couldn&apos;t refresh this inbox: {error}
          {onRetry && (
            <>
              {' '}
              <button type="button" className="font-semibold underline" onClick={onRetry}>Retry</button>
            </>
          )}
        </div>
      )}
      {actionError && <p role="alert" className="px-4 py-2 text-xs text-danger">Could not complete this action: {actionError}. Try again.</p>}
      {sync && (
        <div className="flex flex-wrap items-center gap-2 border-b border-status-warn/20 px-4 py-2.5 text-xs">
          <span className="min-w-0 flex-1 text-ink">{sync.message}</span>
          <button type="button" className="shrink-0 font-semibold underline" onClick={() => requestNavigation({ kind: 'settings', section: 'Integrations' })}>Open sync settings</button>
        </div>
      )}
      <div id="attention-items" className="divide-y divide-surface-border">
        {groups.map((group) => (
          <div key={group.kind} className="px-4 py-2.5">
            <div className="text-[10px] uppercase tracking-wider font-semibold text-ink-muted mb-1.5">{group.label} · {group.totalCount}</div>
            <div className="space-y-2">
              {group.items.map((item) => {
                const rec = item.kind === 'recovery' ? recoveryById.get(item.id) : undefined;
                if (rec) return <RecoveryRow key={rec.id} item={rec}
                  detail={`${formatRecordedAt(rec.startedAt) ?? item.ageLabel} · ${reasonLabel(rec.reason)} · ${formatDuration(rec.durationS)} · ${formatBytes(rec.sizeBytes)}`}
                  onOpen={onOpen} onChanged={onChanged} />;
                return (
                  <div key={`${item.kind}:${item.id}`} className="flex items-center gap-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-ink">{item.title}</div>
                      <div className="text-xs text-ink-muted">
                        {item.ageLabel}
                      </div>
                    </div>
                    <button
                      disabled={busy !== null}
                      aria-label={`${item.actionLabel}: ${item.title}`}
                      className="shrink-0 px-2.5 py-1 rounded-md bg-surface border border-surface-border text-xs font-medium text-ink hover:border-brand-indigo/40 disabled:opacity-40"
                      onClick={() => void primaryAction(item.kind, item.id)}
                    >
                      {item.actionLabel}
                    </button>
                  </div>
                );
              })}
              {group.hiddenCount > 0 && (
                <button type="button" className="text-xs text-brand-indigo underline" onClick={() => {
                  if (!expanded) setExpanded(true);
                  else setLimits(current => ({ ...current, [group.kind]: group.totalCount - group.items.length - group.hiddenCount + 20 }));
                }}>{expanded ? `Show next ${Math.min(20, group.hiddenCount)} of ${group.hiddenCount} remaining` : `+${group.hiddenCount} more — view all`}</button>
              )}
              {expanded && group.totalCount - group.items.length - group.hiddenCount > 0 && <button type="button" className="ml-3 text-xs text-brand-indigo underline" onClick={() => setLimits(current => ({ ...current, [group.kind]: Math.max(0, group.totalCount - group.items.length - group.hiddenCount - 20) }))}>Previous 20</button>}
            </div>
          </div>
        ))}
      </div>
      </Expandable>
    </section>
  );
}

function reasonLabel(reason: RecoveryInboxItem['reason']): string {
  return reason === 'microphone-only' ? 'microphone audio only'
    : reason === 'system-only' ? 'app audio only'
      : reason === 'not-indexed' ? 'not added to Library' : 'file needs repair';
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return 'duration unknown';
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}
