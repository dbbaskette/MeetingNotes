import {useWorkspacePanes} from './components/WorkspacePanes';
import { onLibraryChange } from './lib/library-changes';
// electron/renderer/src/App.tsx
//
// Kept as one file on purpose (#256): AppInner is the renderer root that
// owns navigation, recording and global-shortcut state in one ordered set of
// hooks; splitting it would mean threading that state through new props or
// contexts rather than moving self-contained code.
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { RenameDialog } from './components/MeetingRowMenu';
import { LibraryView } from './views/LibraryView';
import { PermissionsModal } from './components/PermissionsModal';
import { ToastHost, useToast } from './components/Toasts';
import { LazyMotion, MotionConfig } from 'motion/react';

const loadMotionFeatures = () => import('./components/motion/features').then((module) => module.default);
import { RecordingPill } from './components/motion/RecordingPill';
import { SearchPalette, type SearchSeed, type PaletteTarget } from './components/SearchPalette';
import { PipelineStatusBar } from './components/PipelineStatusBar';
import { Icon } from './components/icons';
import { ErrorBoundary } from './components/ErrorBoundary';
import { api } from './ipc/client';
import { resolveDark, type ThemeChoice } from './lib/theme';
import { firstRunStatus } from './lib/setup-wizard';
import { requestLeave } from './lib/unsaved-guard';
import { createNavHistory, viewsEqual, type NavHistory } from './lib/nav-history';
import { liveCapture } from './lib/live-capture';
import { SILENCE_AUTO_STOP_REASON, useSilencePrompt } from './lib/silence-prompt';
import { BOUNDARY_SPLIT_FAILED_REASON, BOUNDARY_SPLIT_REASON, BOUNDARY_STOP_REASON, useBoundaryPrompt } from './lib/boundary-prompt';
import { onNavigationRequest, type SettingsSectionName } from './lib/deep-link';
import { MeetingDetectedBanner } from './components/MeetingDetectedBanner';
import { recordingStartFeedback, RECORDING_ACTIVE_MESSAGE } from './lib/recording-start-feedback';

const MeetingDetailView = lazy(() => import('./views/MeetingDetailView').then((m) => ({ default: m.MeetingDetailView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const WeeklyView = lazy(() => import('./views/WeeklyView').then((m) => ({ default: m.WeeklyView })));
const ActionsView = lazy(() => import('./views/ActionsView').then((m) => ({ default: m.ActionsView })));
const OnboardingView = lazy(() => import('./views/OnboardingView').then((m) => ({ default: m.OnboardingView })));

const Today = lazy(() => import('./components/Today').then(m=>({default:m.Today})));
const ExploreView = lazy(() => import('./views/ExploreView').then(m=>({default:m.ExploreView})));

type View =
  | { kind: 'today' }
  | { kind: 'people' }
  | { kind: 'collections' }
  | { kind: 'library' }
  | {
      kind: 'detail';
      id: string;
      seekSeconds?: number;
      target?: 'personal'|'actions'|'review'; quote?:string;
      /** Optional row hints so the detail view's loading skeleton can
       *  render the title + stage chips immediately, before the full
       *  meetings:get IPC resolves. Long meetings with hundreds of KB
       *  of transcript markdown can take 200-500ms; without these
       *  hints the user stares at "Loading…" twice over a blank page. */
      hint?: { title?: string; pipelineStage?: string; status?: string };
    }
  | { kind: 'settings'; section?: SettingsSectionName }
  | { kind: 'actions'; groupId?: string | null }
  | { kind: 'weekly' };

/** The exact arguments a recording was started with. Kept on the live-
 *  recording state so an unexpected termination can offer "Record again"
 *  with the same source (#191) instead of making the user re-pick. */
export interface RecordingStartInput {
  title?: string;
  targetPid: number | 'system';
  targetLabel: string;
  mic: boolean;
  groupId?: string | null;
}

/** Lives at the App level (not inside LibraryView) so navigating between
 *  Library / Detail / Settings doesn't wipe the recording state. The Swift
 *  helper is a separate process and keeps running regardless; this state is
 *  just the UI's memory of "we've got a capture going". */
export interface LiveRecording {
  sessionId: string;
  label: string;
  startedAt: string;
  /** How the capture was started — powers the "Record again" retry. */
  startInput?: RecordingStartInput;
}

/** Outer wrapper just mounts ToastHost — the rest of the app lives in
 *  AppInner so it can call useToast for drag-drop import feedback. */
export function App(): React.JSX.Element {
  return (
    <ErrorBoundary scope="app" label="MeetingNotes" variant="root">
      {/* Springs follow the macOS Reduce Motion setting. */}
      {/* LazyMotion + `m` components ship only the animation features in
          use, not the layout and drag engines. */}
      <LazyMotion features={loadMotionFeatures} strict>
        <MotionConfig reducedMotion="user">
          <ToastHost>
            <AppInner />
          </ToastHost>
        </MotionConfig>
      </LazyMotion>
    </ErrorBoundary>
  );
}

function AppInner(): React.JSX.Element {
  const [desktop] = useState(() => window.matchMedia('(min-width: 1080px)'));
  const [wide, setWide] = useState(desktop.matches);
  useEffect(() => {
    const resize = () => setWide(desktop.matches);
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, [desktop]);
  const [view, setView] = useState<View>({ kind: 'library' });

  // Navigation history (#190). Semantics live in lib/nav-history (unit-
  // tested there): de-dup via viewsEqual, forward-truncation on navigate,
  // 50-entry cap, and guard gating on every transition so a dirty summary
  // draft blocks back/forward/navigate exactly once — callers must not
  // pre-guard, or the discard dialog would appear twice.
  const navRef = useRef<NavHistory<View> | null>(null);
  if (navRef.current === null) {
    navRef.current = createNavHistory<View>({ kind: 'library' }, {
      equal: viewsEqual,
      guard: requestLeave,
      onChange: setView,
    });
  }
  // Methods are closures over the history's internal state (no `this`),
  // so destructuring is safe.
  const { navigate, back: goBack, forward: goForward } = navRef.current;

  const [permsOk, setPermsOk] = useState(true);
  const [liveRecording, setLiveRecordingState] = useState<LiveRecording | null>(null);
  // Ref mirror so the once-registered onStateChange listener can read the
  // current session without re-subscribing on every state change.
  const liveRecordingRef = useRef<LiveRecording | null>(null);
  const setLiveRecording = useCallback((r: LiveRecording | null): void => {
    liveRecordingRef.current = r;
    setLiveRecordingState(r);
  }, []);
  // One live-capture history for the whole recording, whichever view is
  // showing. Holding it here means the Library row and the pill on other
  // views read the same "what have we heard" instead of each starting over.
  const liveSessionId = liveRecording?.sessionId ?? null;
  useEffect(() => (liveSessionId ? liveCapture.attach(liveSessionId) : undefined), [liveSessionId]);
  // Same for the "all audio stopped" prompt: one subscription for the whole
  // recording, so moving between the Library row and the pill never drops it.
  useSilencePrompt(liveSessionId);
  useBoundaryPrompt(liveSessionId);
  // Deep links requested by components (hints that point at Settings, a
  // group's open actions, a meeting).
  useEffect(() => onNavigationRequest((link) => { void navigate(link); }), [navigate]);
  // Cmd+K global search palette state (#45). Opens over any view.
  const [searchOpen, setSearchOpen] = useState<SearchSeed | null>(null);
  // Drag-and-drop import state (#1 from the UX review). Tracks whether
  // a user is currently dragging files over the window so we can paint
  // an overlay; the actual file paths arrive via the drop handler.
  const [dragActive, setDragActive] = useState(false);
  const dragCounter = useRef(0);
  const toast = useToast();
  // ⌘R and File ▸ Record from any view. The Record control lives in the
  // Library, so from elsewhere go there first and then open its picker; with
  // a recording already running, say so instead of doing nothing.
  const viewRef = useRef(view);
  viewRef.current = view;
  const showToast = toast.show;
  const toggleRecord = useCallback((): void => {
    const fire = (): void => { window.dispatchEvent(new CustomEvent('mn:toggle-record')); };
    if (viewRef.current.kind === 'library' || (desktop.matches && viewRef.current.kind === 'detail')) { fire(); return; }
    if (liveRecordingRef.current) { showToast({ message: RECORDING_ACTIVE_MESSAGE, durationMs: 5000 }); return; }
    void Promise.resolve(navigate({ kind: 'library' })).then(() => {
      // Two frames: the Library must be the active view (its Record button
      // listens only then). A refused navigation (unsaved edits) leaves the
      // view unchanged and nothing fires.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (viewRef.current.kind === 'library') fire(); }));
    });
  }, [navigate, showToast, desktop]);

  // One settings read at launch, shared by the theme and first-run effects
  // below (#301) — each used to issue its own `settings:getAll`.
  const [initialSettings] = useState(() => api.settings.getAll());

  // Theme: read the persisted choice, apply it, and keep it live. 'system'
  // follows the OS; 'light'/'dark' override. We mirror the resolved choice to
  // localStorage so the inline script in index.html can paint flash-free on
  // the next launch. SettingsView dispatches 'mn:theme-changed' when the user
  // picks a different option.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    let choice: ThemeChoice = 'system';
    let themeChanged = false;

    const apply = (): void => {
      const dark = resolveDark(choice, mq.matches);
      document.documentElement.classList.toggle('dark', dark);
      try { localStorage.setItem('mn-theme', choice); } catch { /* ignore */ }
    };

    void (async () => {
      const all = (await initialSettings) as { theme?: ThemeChoice };
      // A theme picked while the read was in flight wins over the stored one.
      if (!themeChanged) choice = all.theme ?? 'system';
      apply();
    })();

    const onSystemChange = (): void => { if (choice === 'system') apply(); };
    const onThemeChanged = (e: Event): void => {
      themeChanged = true;
      choice = (e as CustomEvent<ThemeChoice>).detail ?? 'system';
      apply();
    };
    mq.addEventListener('change', onSystemChange);
    window.addEventListener('mn:theme-changed', onThemeChanged as EventListener);
    return () => {
      mq.removeEventListener('change', onSystemChange);
      window.removeEventListener('mn:theme-changed', onThemeChanged as EventListener);
    };
  }, [initialSettings]);

  // Global keyboard shortcuts. Cmd+K opens search palette; Cmd+R is
  // dispatched as a custom event the LibraryView's RecordButton wrapper
  // listens for (#5 from the UX review), so the same shortcut works from
  // any view but only acts when the recording UI is mounted.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // Skip when the user is editing text — Cmd+R inside a textarea
      // shouldn't trigger Record.
      const target = e.target as HTMLElement | null;
      const editable = target && (
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
      );
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setSearchOpen(v => v ? null : {});
        return;
      }
      if (!editable && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        toggleRecord();
        return;
      }
      // History navigation (#190). ⌘[ back / ⌘] forward — the same
      // convention Safari and Finder use. The menu items in menu.ts emit
      // the same actions via mn:menu-action; this listener covers the
      // bare keystroke.
      if ((e.metaKey || e.ctrlKey) && e.key === '[') {
        e.preventDefault();
        void goBack();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ']') {
        e.preventDefault();
        void goForward();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack, goForward, toggleRecord]);
  const onPaletteOpen = (t: PaletteTarget): void => {
    // Meeting switch is destructive to an in-flight summary edit session in
    // the detail view — it registers an unsaved-edits guard while dirty.
    // navigate() itself consults the guard, so no separate check here.
    void navigate({
      kind: 'detail',
      id: t.meetingId,
      seekSeconds: t.seekSeconds,
      hint: { title: t.title },
    });
  };

  // Wizard state (#43). `null` = not loaded yet (show nothing),
  // 'needed' = show wizard, 'done' = past onboarding. `forceOpen` is set by
  // the Settings "Run setup again" button to re-open the wizard without
  // clearing onboardedAt — firstRunStatus() folds both inputs into one answer.
  const [onboardStatus, setOnboardStatus] = useState<null | 'needed' | 'done'>(null);
  const [forceOpenSetup, setForceOpenSetup] = useState(false);
  useEffect(() => {
    void (async () => {
      const all = (await initialSettings) as { onboardedAt: string | null };
      setOnboardStatus(firstRunStatus(all.onboardedAt));
    })();
  }, [initialSettings]);
  // Re-open path: recompute from the flag once it flips. onboardedAt stays put.
  useEffect(() => {
    if (forceOpenSetup) setOnboardStatus(firstRunStatus('forced', { forceOpen: true }));
  }, [forceOpenSetup]);

  useEffect(() => {
    void (async () => {
      // Use the authoritative Electron mic-status API, not the helper's
      // probe — the helper falsely reports 'granted' because its audio_capture
      // check creates an empty tap which always succeeds. Audio-capture grant
      // is checked at first Record click via the actual Process Tap call.
      const mic = (await api.permissions.micStatus()) as string;
      setPermsOk(mic === 'granted');
    })();
  }, []);

  // If the helper exits on its own (target app quit, parent-watch timeout,
  // idle stop), the main process broadcasts a state change. A USER-initiated
  // stop never produces an 'idle'/'error' broadcast (that path goes through
  // 'stopping' and the LiveRecordingRow's own onStopped callback), so seeing
  // one here means the capture died unexpectedly — surface it loudly with
  // the helper's reason instead of silently swallowing the banner (#191).
  // The partial audio file still lands in the library via the watcher.
  useEffect(() => {
    let revision = 0;
    void api.recording.active().then(rows => {
      if (revision !== 0 || liveRecordingRef.current) return;
      const active = rows.find(row => !row.disposable);
      if (active) setLiveRecording(active);
    }).catch(() => { /* no guessed capture state */ });
    const off = api.recording.onStateChange(({ sessionId, state, reason }) => {
      const token = ++revision;
      if (state === 'starting' || state === 'recording' || state === 'stopping') {
        if (liveRecordingRef.current?.sessionId !== sessionId) {
          void api.recording.active().then(async rows => {
            const active = rows.find(row => row.sessionId === sessionId && !row.disposable);
            if (active && await api.recording.state(sessionId) !== 'idle' && token === revision && !liveRecordingRef.current) setLiveRecording(active);
          }).catch(() => { /* existing live row remains authoritative */ });
        }
        return;
      }
      if (state !== 'idle' && state !== 'error') return;
      const cur = liveRecordingRef.current;
      if (cur?.sessionId !== sessionId) return;
      void api.recording.state(sessionId).then(authoritative => {
        if (token !== revision) return;
        if (authoritative !== 'idle' && authoritative !== 'error') return;
        if (liveRecordingRef.current?.sessionId === sessionId) setLiveRecording(null);
      // An automatic stop after silence (#305) is expected, not a failure:
      // the user was warned with a countdown and the recording is complete.
      if (state === 'idle' && reason === SILENCE_AUTO_STOP_REASON) {
        toast.show({ message: 'Recording stopped automatically after all audio went silent. It was saved to the Library.', durationMs: 12_000 });
        return;
      }
      // Next meeting: the new recording arrives as an auto-started one and
      // replaces this row; nothing to report unless it could not start.
      if (state === 'idle' && reason === BOUNDARY_SPLIT_REASON) return;
      if (state === 'idle' && reason === BOUNDARY_STOP_REASON) {
        toast.show({ message: 'Recording stopped. It was saved to the Library.', durationMs: 8_000 });
        return;
      }
      if (state === 'idle' && reason === BOUNDARY_SPLIT_FAILED_REASON) {
        toast.show({ message: 'The recording was saved to the Library, but a new recording could not start for the next meeting.', variant: 'error', durationMs: 12_000 });
        return;
      }
      const why = state === 'error'
        ? reason ?? 'the recorder hit an error'
        : reason ?? 'the capture process exited';
      toast.show({
        message: `Recording stopped unexpectedly — ${why}. Check Library or Needs attention for recoverable audio.`,
        variant: 'error',
        durationMs: 10_000,
        action: cur.startInput
          ? {
              label: 'Record again',
              onClick: async () => {
                try {
                  const r = await api.recording.start(cur.startInput!) as { sessionId: string };
                  setLiveRecording({
                    sessionId: r.sessionId,
                    label: cur.label,
                    startedAt: new Date().toISOString(),
                    startInput: cur.startInput,
                  });
                } catch (e) {
                  const feedback = await recordingStartFeedback(e, api.recording);
                  toast.show({
                    message: feedback.message,
                    variant: feedback.kind === 'info' ? 'default' : 'error',
                  });
                }
              },
            }
          : undefined,
      });
      }).catch(() => { /* uncertain recorder state: retain Stop and don't announce success */ });
    });
    return () => { revision++; off(); };
  }, [toast, setLiveRecording]);

  // Application menu actions. Items in the View / File menus emit named
  // actions; we map them to local state. (#5 from the UX review.)
  useEffect(() => {
    const off = api.onMenuAction((action) => {
      if(action!=='undo'&&document.querySelector('[role="dialog"][aria-modal="true"]'))return;
      switch (action) {
        case 'undo':
          if ((document.activeElement as HTMLElement)?.closest('input,textarea,[contenteditable="true"]')) { void api.app.undoEdit(); break; }
          // A modal owns its operation; background group Undo must not run.
          if (document.querySelector('[role="dialog"][aria-modal="true"]')) break;
          window.dispatchEvent(new CustomEvent('mn:undo-group-move'));
          break;
        case 'undo-group-move':
          if (!document.querySelector('[role="dialog"][aria-modal="true"]')) window.dispatchEvent(new CustomEvent('mn:undo-group-move'));
          break;
        case 'toggle-record':
          toggleRecord();
          break;
        case 'view-library':
          void navigate({ kind: 'library' });
          break;
        case 'view-weekly':
          void navigate({ kind: 'weekly' });
          break;
        case 'view-actions':
          void navigate({ kind: 'actions' });
          break;
        case 'view-settings':
          void navigate({ kind: 'settings' });
          break;
        case 'nav-back':
          void goBack();
          break;
        case 'nav-forward':
          void goForward();
          break;
        case 'open-search':
          setSearchOpen({});
          break;
      }
    });
    return () => { off(); };
  }, [goBack, goForward, navigate, toggleRecord]);

  // meetingnotes://open?id=… — main process emits this when an external
  // caller invokes the URL scheme (#77). Navigate to the detail view.
  // navigate() consults the unsaved-edits guard.
  useEffect(() => {
    const off = api.onOpenMeeting((id) => {
      void navigate({ kind: 'detail', id });
    });
    return () => { off(); };
  }, [navigate]);

  // Auto-record-started — main process started a recording on its own
  // (Zoom + autoRecordZoom). Route into LiveRecording so the in-progress
  // card appears without a manual click. (#78 follow-up)
  useEffect(() => {
    const off = api.onAutoRecordingStarted(({ sessionId, label, startedAt, startInput }) => {
      setLiveRecording({ sessionId, label, startedAt, startInput });
    });
    return () => { off(); };
  }, [setLiveRecording]);

  // Window-level drag-and-drop. We listen on document so a drop anywhere
  // in the window works — not just over the library list. The dragCounter
  // ref handles the dragenter/dragleave fires from child elements, which
  // would otherwise toggle the overlay off-and-on as the cursor crosses
  // internal boundaries. (#1 from the UX review.)
  useEffect(() => {
    const onDragEnter = (e: DragEvent): void => {
      // Only react when the dragged payload is files. Text drags from
      // inside the app shouldn't paint the import overlay.
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      e.preventDefault();
      dragCounter.current += 1;
      setDragActive(true);
    };
    const onDragOver = (e: DragEvent): void => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent): void => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      dragCounter.current = Math.max(0, dragCounter.current - 1);
      if (dragCounter.current === 0) setDragActive(false);
    };
    const onDrop = (e: DragEvent): void => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      e.preventDefault();
      dragCounter.current = 0;
      setDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const paths = files
        .map((f) => api.meetings.pathForDroppedFile(f))
        .filter((p): p is string => typeof p === 'string' && p.length > 0);
      if (paths.length === 0) {
        // Never swallow a drop: say why nothing happened.
        toast.show({ message: "Couldn't import: drop audio files from Finder (.m4a or .mp3).", variant: 'error', durationMs: 6000 });
        return;
      }
      void (async () => {
        try {
          const r = await api.meetings.importDropped(paths);
          if (r.imported > 0 && r.skipped.length === 0) {
            toast.show({
              message: `Imported ${r.imported} recording${r.imported === 1 ? '' : 's'} to inbox`,
              durationMs: 4000,
            });
          } else if (r.imported > 0 && r.skipped.length > 0) {
            toast.show({
              message: `Imported ${r.imported}, skipped ${r.skipped.length} (${r.skipped[0]!.reason})`,
              durationMs: 5000,
            });
          } else if (r.skipped.length > 0) {
            toast.show({
              message: `Couldn't import: ${r.skipped[0]!.reason}`,
              durationMs: 5000,
            });
          }
        } catch (e) {
          toast.show({
            message: `Import failed: ${(e as Error).message}`,
            durationMs: 5000,
          });
        }
      })();
    };
    document.addEventListener('dragenter', onDragEnter);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('dragenter', onDragEnter);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, [toast]);

  const [renameAfterStop,setRenameAfterStop]=useState<{id:string;title:string}|null>(null);
  function stopped(summary:string):void {
    const sessionId=liveRecording?.sessionId;setLiveRecording(null);
    toast.show({message:summary,durationMs:5000});
    if(sessionId)void api.recording.meeting(sessionId).then(meeting=>{if(meeting)toast.show({message:'Recording saved to Library',durationMs:15000,action:{label:'Rename',onClick:()=>setRenameAfterStop(meeting)}});}).catch(()=>{});
  }
  // Stable identities: LibraryView hands onOpen to every memoized LibraryRow,
  // so an inline arrow here re-rendered all rows on each App render (#301).
  type LibraryViewProps = ComponentProps<typeof LibraryView>;
  const openFromLibrary = useCallback<LibraryViewProps['onOpen']>(
    (id, hint, opts) => void navigate({ kind: 'detail', id, hint, seekSeconds: opts?.seekSeconds }), [navigate]);
  const navFromLibrary = useCallback<LibraryViewProps['onNav']>(
    (target) => { if (target !== viewRef.current.kind) void navigate({ kind: target }); }, [navigate]);
  useEffect(() => onLibraryChange(({ ids, deleted }) => {
    const current = viewRef.current;
    if (deleted && current.kind === 'detail' && ids.includes(current.id)) void navigate({ kind: 'library' });
  }), [navigate]);
  const openSearch = useCallback((seed: SearchSeed = {}) => setSearchOpen(seed), []);
  const visitedWeekly = useRef(false);
  if (view.kind === 'weekly') visitedWeekly.current = true;
  const readyForViews = onboardStatus === 'done' && permsOk;
  const workspace = readyForViews && wide && (view.kind === 'library' || view.kind === 'detail');
  const shell=readyForViews && wide;
  const panes=useWorkspacePanes(workspace && view.kind==='detail'?view.id:undefined);
  const libraryVisible = view.kind === 'library' || (workspace && !panes.focused);
  const libraryView = (
    <div className="h-full min-w-0" hidden={!libraryVisible && (!shell || panes.focused)}>
    <ErrorBoundary scope="library" label="The Library">
    <LibraryView
      active={libraryVisible}
      wide={wide}
      screen={view.kind==='detail'?'library':view.kind}
      currentId={view.kind === 'detail' ? view.id : undefined}
      onOpen={openFromLibrary}
      onNav={navFromLibrary}
      onOpenSearch={openSearch} liveRecording={liveRecording}
      onStartRecording={setLiveRecording}
      onRecordingStopped={stopped}
    /></ErrorBoundary></div>
  );
  const weeklyView = visitedWeekly.current && (
    <div className="h-full" hidden={view.kind !== 'weekly'}>
    <ErrorBoundary scope="weekly" label="The Weekly view" onLeave={() => void navigate({ kind: 'library' })}>
    <WeeklyView active={view.kind === 'weekly'} onNav={(target) => { if (target !== 'weekly') void navigate({ kind: target }); }}
      onOpenMeeting={(id) => void navigate({ kind: 'detail', id })} />
    </ErrorBoundary>
    </div>
  );
  const activeView = onboardStatus === null ? (
    <div className="p-8 text-sm text-ink-muted">Loading…</div>
  ) : onboardStatus === 'needed' ? (
    <OnboardingView onFinished={() => { setForceOpenSetup(false); setOnboardStatus('done'); }} />
  ) : !permsOk ? (
    <PermissionsModal onAllGranted={() => setPermsOk(true)} />
  ) : workspace && view.kind === 'library' ? (
    <div className="flex items-center justify-center flex-col gap-2 bg-surface text-ink-muted">
      <h2 className="font-serif text-3xl text-ink">Select a meeting</h2>
      <p className="text-sm">Choose a recording to read its notes or transcript.</p>
      <button className="btn-secondary mt-3" onClick={()=>openSearch()}>Search meetings ⌘K</button>
    </div>
  ) : view.kind === 'library' || view.kind === 'weekly' ? null : view.kind === 'today' ? (
    <Today onNav={navFromLibrary} onSearch={openSearch} />
  ) : view.kind === 'people' || view.kind === 'collections' ? (
    <ExploreView kind={view.kind} onNav={navFromLibrary} onSearch={openSearch} />
  ) : view.kind === 'actions' ? (
    <ActionsView key={view.groupId ?? 'all'} initialGroupId={view.groupId} onNav={target => void navigate({ kind: target })} onOpen={id => void navigate({ kind: 'detail', id })} />
  ) : view.kind === 'detail' ? (
    <MeetingDetailView key={view.id} embedded={workspace} focused={panes.focused} onToggleFocus={panes.toggle}
      id={view.id}
      seekSeconds={view.seekSeconds} target={view.target} quote={view.quote}
      hint={view.hint}
      onBack={() => void (navRef.current!.canBack() ? goBack() : navigate({ kind: 'library' }))}
    />
  ) : (
    <SettingsView
      initialSection={view.section}
      onNav={(target) => { if (target !== 'settings') void navigate({ kind: target }); }}
      onRunSetupAgain={() => { void navigate({ kind: 'library' }); setForceOpenSetup(true); }}
    />
  );
  // Each view fails on its own (#251): the recording banner, status bar and
  // the other views sit outside these boundaries and stay usable. The active
  // view's boundary is keyed so opening another meeting clears a failure.
  const activeScope = onboardStatus === 'needed' ? 'onboarding' : !permsOk ? 'permissions' : view.kind;
  const activeLabel = view.kind === 'detail' ? 'This meeting' : view.kind === 'settings' ? 'Settings' : 'This screen';
  const body = <Suspense fallback={<div className="p-8 text-sm text-ink-muted" role="status">Loading view…</div>}>{readyForViews && libraryView}{readyForViews && weeklyView}
    {activeView && <ErrorBoundary scope={activeScope} label={activeLabel} resetKey={view.kind === 'detail' ? `detail:${view.id}` : activeScope}
      onLeave={readyForViews ? () => void navigate({ kind: 'library' }) : undefined}>{activeView}</ErrorBoundary>}</Suspense>;

  // Compact recording pill on views that don't show the LibraryView's inline
  // live row. Keeps the user aware that capture is still going even when
  // they've drilled into a meeting or wandered into settings.
  const showTopBanner = liveRecording && !libraryVisible;

  return (
    <>
      {showTopBanner
        ? <><div className="window-drag-strip" data-split="left" /><div className="window-drag-strip" data-split="right" /></>
        : <div className="window-drag-strip" />}
      {/* The shell is a flex column that fills #root (height: 100% from
          index.css). Views below render inside the flex-1 slot and own
          their own scroll regions — the document itself doesn't scroll
          anymore, which is what lets Library / Detail keep their
          headers and filter chips pinned in place. */}
      <div className="h-full flex flex-col">
        {/* Meeting detection on every view (#297). The Library shows the same
            banner inline; elsewhere it floats under the title bar. */}
        {readyForViews && !liveRecording && !libraryVisible && (
          <div className="fixed left-1/2 top-9 z-[940] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2">
            <MeetingDetectedBanner className="material-dialog bg-surface shadow-pop" onStartRecording={({ sessionId, label, startInput }) => setLiveRecording({
              sessionId, label, startInput, startedAt: new Date().toISOString(),
            })} />
          </div>
        )}
        {showTopBanner && (
          <RecordingPill
            sessionId={liveRecording!.sessionId}
            label={liveRecording!.label}
            startedAt={liveRecording!.startedAt}
            groupId={liveRecording!.startInput?.groupId}
            title={liveRecording!.startInput?.title}
            micEnabled={liveRecording!.startInput?.mic}
            onStopped={stopped}
            onRestarted={setLiveRecording}
          />
        )}
        <div className={`flex-1 min-h-0 ${shell ? 'library-workspace' : ''}`} style={shell?panes.style:undefined}
          data-layout={shell?(panes.focused?'focus':workspace?'browse':'section'):undefined}>
          {body}
          {shell && !panes.focused && panes.sidebar}
          {workspace && !panes.focused && panes.list}
        </div>
        {onboardStatus === 'done' && (
          <PipelineStatusBar onOpenMeeting={(id) => void navigate({ kind: 'detail', id })} />
        )}
      </div>
      {searchOpen && <SearchPalette open seed={searchOpen} onNav={navFromLibrary}
        onClose={() => setSearchOpen(null)}
        onOpenMeeting={onPaletteOpen}
      />}
      {renameAfterStop&&<RenameDialog meeting={renameAfterStop} onClose={()=>setRenameAfterStop(null)} onSaved={()=>{setRenameAfterStop(null);}}/>}
      {dragActive && <DropOverlay />}
    </>
  );
}

/** Full-window translucent overlay shown while files are being dragged
 *  in. Pure visual feedback — the actual drop is handled by the
 *  document-level listener in AppInner. */
function DropOverlay(): React.JSX.Element {
  return (
    <div className="fixed inset-0 z-[2000] pointer-events-none flex items-center justify-center bg-brand-indigo/15 backdrop-blur-[2px]">
      <div className="bg-surface rounded-2xl shadow-pop border-2 border-dashed border-brand-indigo px-10 py-8 flex flex-col items-center gap-3 max-w-md text-center">
        <Icon name="download" className="w-9 h-9 text-ink-muted opacity-60 mb-1" />
        <div className="text-base font-semibold">Drop audio to import</div>
        <div className="text-xs text-ink-muted">
          .m4a or .mp3 — files land in your inbox as
          new pending meetings.
        </div>
      </div>
    </div>
  );
}
