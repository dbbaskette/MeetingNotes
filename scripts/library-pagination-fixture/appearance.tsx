import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { findManualTerms } from '../../electron/shared/terminology-matcher';
import { createPreviewApi } from '../../electron/renderer/src/dev/preview-api';
import type { MeetingDetail } from '../../electron/renderer/src/views/MeetingDetailView';
import type { NavTarget } from '../../electron/renderer/src/components/AppNav';
import '../../electron/renderer/src/index.css';

// Only in-memory bridge data; never the app main, file audio or real services.
window.api = createPreviewApi();
window.api.permissions.micStatus = async () => 'denied';
window.api.export.taskDeliveryHistory = async () => [];
const setMediaAttribute = HTMLMediaElement.prototype.setAttribute;
HTMLMediaElement.prototype.setAttribute = function (name, value) {
  if (name === 'src' && value.startsWith('file://')) return;
  setMediaAttribute.call(this, name, value);
};
const fixture = { captures: 0, preparations: 0, confirmations: 0 };
(window as any).fixture = fixture;
const groupId = '00000000-0000-4000-8000-000000000001';
let pinned = false, actionDone = false;
const meeting: MeetingDetail = {
  id: 'design', title: 'Product planning — autumn release', groupId, groupName: 'Product & design',
  startedAt: '2026-10-15T14:00:00Z', durationS: 1800, pipelineStage: 'done', status: 'done',
  errorMessage: null, stageStartedAt: null, stageEtaMs: null, stageEtaRough: false,
  skipSpeakerId: false, userIdentified: true, audioPath: '', rawTranscriptText: null,
  transcriptMd: '[Alice 00:00] Let’s review the autumn release.\n[Bob 00:15] The prototype is ready for feedback.\n[Alice 00:32] We will share the revised design on Friday.\n[Bob 02:12] Keep expandable meeting groups in the Library.',
  summaryMd: '## Overview\nThe team reviewed the autumn release and agreed to share the revised design on Friday.\n\n## Key discussion points\n- **Design:** simplify navigation while keeping familiar workflows.\n- **Quality:** verify accessibility and the narrow-window layout.\n\n## Decisions\n- Keep expandable meeting groups in the Library.\n\n## Next steps\n- Share the revised design for feedback.',
  speakers: [
    { localLabel: 'SPEAKER_00', rosterId: 'alice', displayName: 'Alice', confidence: 1 },
    { localLabel: 'SPEAKER_01', rosterId: 'bob', displayName: 'Bob', confidence: 1 },
  ],
  actionItems: [{ id: 'task', text: 'Share the revised design for feedback', ownerName: 'Bob',
    dueDate: null, status: 'open', exportedTo: [], sourceQuote: null, isMine: false }],
  models: { stt: 'Apple SpeechTranscriber', llm: 'local summary model' },
};
window.api.terminology.preview = async input => {
  const source = input.source;
  return {
    revision: 'a'.repeat(64), history: [], stale: false, previousCorrections: false,
    matches: source ? (['transcript', 'summary'] as const).flatMap(artifact => {
      const body = artifact === 'summary' ? meeting.summaryMd : meeting.transcriptMd;
      return findManualTerms(artifact === 'summary' ? [body ?? ''] :
        (body ?? '').split('\n').map(line => line.replace(/^\[.*?\] /, '')), { ...input, source })
        .map(m => ({ ...m, key: artifact + '/' + m.key, artifact }));
    }) : [],
  };
};
const rows = Array.from({ length: 8 }, (_, i) => ({ ...meeting, id: `design-${i}`, slug: `design-${i}`,
  title: i === 0 ? meeting.title : ['Customer feedback', 'Weekly product sync', 'Release readiness'][i % 3],
  groupId: i < 2 ? null : groupId, groupName: i < 2 ? null : meeting.groupName,
  startedAt: new Date(2026, 9, 15 - Math.floor(i / 3), 15 - (i % 3) * 2).toISOString(),
  preview: ['Share the revised design on Friday', 'Move the beta to Wednesday', 'Check the final layout', 'Review keyboard shortcuts'][i % 4],
  actionItemsCount: 1, unidentifiedCount: 0,
}));
const journal: Awaited<ReturnType<typeof window.api.journal.read>>={marks:[],reviewed:false,history:[],resolved:[]};
window.api.journal.memory=async()=>[];
window.api.journal.series=async()=>groupId;
window.api.journal.seriesBrief=async()=>window.api.groups.brief(groupId);
window.api.journal.read=async()=>structuredClone(journal);
window.api.journal.change=async(_id,edit)=>{
 if(edit.op==='mark')journal.marks.push({...edit,id:'test-mark'});
 if(edit.op==='review')journal.reviewed=edit.value;
 if(edit.op==='decision')journal.history.unshift({...edit,version:edit.version+1,at:meeting.startedAt!});
 return structuredClone(journal);
};
window.api.journal.wave=async()=>Array.from({length:512},(_,i)=>20+(i*23)%77);
window.api.journal.pending=async()=> (await window.api.journal.recent(null)).filter(r=>!r.reviewed);
window.api.journal.recent=async()=>[{id:rows[0]!.id,title:meeting.title,groupId,groupName:meeting.groupName,startedAt:meeting.startedAt!,reviewed:journal.reviewed,decisions:['Keep expandable meeting groups in the Library.'],history:journal.history,questions:['When should we share the prototype?']}];
window.api.permissions.calendar=async()=>({enabled:true,state:'fullAccess'});
window.api.permissions.calendarCheck=async()=>({ok:true,source:'mac',now:null,next:{seriesId:"series",title:meeting.title,start:meeting.startedAt!,end:meeting.startedAt!,attendees:[]}});
(window as any).resetActions=()=>{actionDone=false;};
(window as any).sharedQueries=[];
window.api.search.run=async(query,_limit,_group,request)=>{
  (window as any).sharedQueries.push(query);
  return {status:'complete',hits:request?.facets?.speakerId||query==='autumn'?[{meetingId:meeting.id,title:meeting.title,source:'transcript',snippet:'We will share the autumn release prototype.',seconds:17}]:[]};
};
window.api.search.ask=async(query,scope)=>{
  (window as any).sharedQueries.push(query);
  (window as any).askedWith=scope;
  return {found:true,asked:true,endpoint:{local:true},scopeLabel:'Two meetings with Bob',answer:'The team kept expandable groups [1] and will share a prototype [2].',
    sources:[{n:1,title:'Design review',meetingId:'review',kind:'summary',heading:'Decisions',startedAt:meeting.startedAt,startS:null,snippet:'Keep expandable groups.'},
    {n:2,title:meeting.title,meetingId:meeting.id,kind:'transcript',heading:null,startedAt:meeting.startedAt,startS:17,snippet:'We will share the autumn release prototype.'}]};
};
window.api.journal.personal=async()=>[{id:rows[0]!.id,title:meeting.title,snippet:'My private reminder'}];
const counts = { all: 8, pending: 0, processing: 0, done: 8, failed: 0 };
window.api.groups.list = async () => ({ groups: [{ id: groupId, name: meeting.groupName!, count: 6, pinned }], allCount: 8, ungroupedCount: 2 }) as any;
window.api.groups.pin = async (_id, value) => { pinned = value; };
const task = { id: 'live-action', meetingId: 'design', meetingTitle: meeting.title, text: 'Share the revised design for feedback', ownerName: 'Bob', dueDate: '2026-10-30', groupName: meeting.groupName, processing: false };
window.api.actionItems.list = async filter => ({ items: actionDone || filter.unassigned || filter.speakerId==='alice' || filter.due === 'undated' || filter.due === 'reminders' || filter.due === 'today' || filter.waiting ? [] : [task], total: actionDone || filter.unassigned || filter.speakerId==='alice' || filter.due === 'undated' || filter.due === 'reminders' || filter.due === 'today' || filter.waiting ? 0 : 1, owners: ['Bob'], identified: true });
window.api.actionItems.reextract=async()=>({token:'fixture',changes:[
  {kind:'add',proposed:{text:'Invite the team',owner:'Bob',due_date:null}},
  {kind:'remove',previous:{id:'keep',text:'Call Pat',ownerName:null,dueDate:null,sourceQuote:null,status:'done',exportedTo:['fixture']}}
]});
window.api.actionItems.applyReview=async (_id,token,choices)=>{
 if(token!=='fixture'||JSON.stringify(choices)!=='[0]')throw Error('Unexpected changes');
 (window as any).reviewApplied=true;
};
window.api.actionItems.setStatus = async () => { actionDone = true; };
window.api.groups.brief = async () => ({ meetings: [{ id: 'design', title: meeting.title, startedAt: meeting.startedAt!, decisions: ['Keep expandable meeting groups'], questions: ['When should we share the prototype?'], overview: 'Review the autumn release', missingNotes: false, prep: [{ heading: 'Topics for Next Time', items: ['Decide the launch date'] }] }], actions: [task], openActionCount: 1 });
window.api.speakers.profiles = async () => [{ space: 'synthetic-native', confirmedAt: '2026-10-22T12:00:00Z', source: 'Planning · SPEAKER_00', canUndo: true }];
window.api.speakers.review = async () => [{ label: 'SPEAKER_00', reason: 'Needs at least 10 seconds of clear speech across two turns.', suggestions: [] }];
window.api.meetings.listPage = async query => {
  const items = rows.filter(row => query.groupId === undefined || row.groupId === query.groupId);
  return { items, total: items.length, nextCursor: null, counts } as any;
};
type Queue = Awaited<ReturnType<typeof window.api.pipeline.status>>;
const listeners = new Set<(value: Queue) => void>();
const stages = new Set<(id: string) => void>();
window.api.pipeline.onMeetingStageChange = listener => {
  stages.add(listener);
  return () => { stages.delete(listener); };
};
let queue = await window.api.pipeline.status();
const subscriptions: Array<[string, string, boolean]> = [];
window.api.meetings.subscriptionStatus = async () => ({
  codex: { ready: true, message: 'Synthetic account' },
  claude: { ready: false, message: 'Sign in with your plan' },
});
window.api.meetings.summarizeWith = async (id, provider, confirmed) => {
  subscriptions.push([id, provider, confirmed]);
  const row = rows.find(item => item.id === id)!;
  row.models = { ...row.models, llm: 'Codex' };
};
const queueCalls = { subscriptions, cancel: [] as string[], clear: 0, deleted: [] as string[] };
const publish = (patch: Partial<Queue>) => {
  queue = { ...queue, ...patch };
  listeners.forEach(listener => listener(queue));
};
window.api.pipeline.onStatusChange = listener => { listeners.add(listener); return () => listeners.delete(listener); };
window.api.pipeline.status = async () => queue;
let releaseRun: (() => void) | undefined;
window.api.pipeline.cancel = async id => {
  queueCalls.cancel.push(id);
  if (queue.currentId === id) {
    publish({ cancelling: true });
    await new Promise<void>(resolve => { releaseRun = resolve; });
    publish({ currentId: null, cancelling: false, speechWork: undefined });
  } else {
    const queueIds = queue.queueIds.filter(value => value !== id);
    publish({ queueIds, queueLength: queueIds.length });
  }
  Object.assign(rows.find(row => row.id === id)!, { status: 'pending' });
  stages.forEach(listener => listener(id));
};
window.api.meetings.delete = async id => { queueCalls.deleted.push(id); return true; };
window.api.pipeline.clear = async () => {
  queueCalls.clear++;
  const cleared = queue.queueIds;
  publish({ queueIds: [], queueLength: 0 });
  return { cleared };
};
(window as any).queueTest = { calls: queueCalls, publish, release() { releaseRun?.(); }, summarize() {
  Object.assign(rows[1]!, { pipelineStage: 'summarizing' });
  publish({ speechWork: undefined });
  stages.forEach(listener => listener(rows[1]!.id));
}, start() {
  Object.assign(rows[1]!, { title: 'Customer feedback and launch planning with the design team', status: 'processing', pipelineStage: 'transcribing' });
  Object.assign(rows[2]!, { status: 'processing', pipelineStage: 'discovered' });
  publish({ currentId: rows[1]!.id, paused: false, cancelling: false, queueLength: 1, queueIds: [rows[2]!.id],
    speechWork: { transcription: 'running', transcriptionFraction: 0.62, speakers: 'running', sequential: false } });
} };
window.api.meetings.listIds = async filter => rows.filter(row => filter === 'all' || row.status === filter).map(row => row.id);
window.api.meetings.getMany = async ids => structuredClone(rows.filter(row => ids.includes(row.id))) as any;
window.api.actionItems.update = async (id,fields) => {
  if(id!=='task') throw Error('Unexpected task');
  Object.assign(meeting.actionItems[0]!,fields);
};
window.api.meetings.saveDraft = async (_id,kind,draft) => {
  meeting.drafts ??= {};
  if(draft)meeting.drafts[kind]=draft;
  else delete meeting.drafts[kind];
  return 1;
};
window.api.meetings.get = async id => ({ ...meeting, ...rows.find(row => row.id === id), id, transcriptMd: undefined, rawTranscriptText: undefined }) as any;
window.api.meetings.savePersonalNotes = async (id, expected, text) => {
  if (id !== meeting.id || expected !== (meeting.personalNotes ?? '')) throw Error('Unexpected notes update');
  meeting.personalNotes = text;
  return { saved: true, text };
};
window.api.meetings.getTranscript = async () => ({ transcriptMd: meeting.transcriptMd, rawTranscriptText: null });
window.api.meetings.getSpeakerReview = async () => ({ speakers: meeting.speakers.map(sp => ({ ...sp,
  state: sp.assignmentSource === 'automatic' ? 'automatic' : 'confirmed', needsReview: false, segmentCount: 12, durationS: 450, lineCount: 32,
})) }) as any;
window.api.speakers.assign = async () => {
  fixture.confirmations++;
  meeting.speakers[0]!.assignmentSource = 'manual';
  return 'alice';
};
(window as any).setAutomaticVoice = () => { meeting.speakers[0]!.assignmentSource = 'automatic'; };
window.api.meetings.getStatus = async id => (rows.find(row => row.id === id) ?? meeting) as any;
window.api.speakers.list = async () => [{ id: 'alice', displayName: 'Alice' }, { id: 'bob', displayName: 'Bob' }] as any;
window.api.recording.start = async () => { fixture.captures++; throw Error('Capture forbidden in appearance fixture'); };
window.api.nativeSpeech.status = async () => ({ supported: true, appleReady: true, speakerReady: true, busy: false, phase: 'Ready', progress: 1, error: null }) as any;
window.api.nativeSpeech.prepare = async () => { fixture.preparations++; throw Error('Preparation forbidden in appearance fixture'); };
window.api.weekly.getStructured = async (year, week) => ({
  isoYear: year, isoWeek: week, rangeStart: '2026-10-12T00:00:00Z', rangeEnd: '2026-10-18T23:59:59Z',
  totalDurationS: 1800, inProgress: false, hasFreshCache: true, savedAt: '2026-10-16T12:00:00Z',
  meetings: [{ id: 'design', title: meeting.title, startedAt: meeting.startedAt, durationS: 1800,
    speakerCount: 2, highlight: 'Autumn release and accessible design review.' }],
  openActionGroups: [], openActionCount: 0,
}) as any;
window.api.weekly.getNarrative = async () => ({
  narrative: 'The team aligned on the autumn release and reviewed the updated design. Clear navigation and accessible reading surfaces remain the priorities.',
  themes: [{ title: 'Product quality', detail: 'Keep the familiar workflows and improve their clarity.', meetings: [meeting.title] }],
  decisions: ['Keep expandable groups in the Library.'], generatedAt: '2026-10-16T12:00:00Z', fromCache: true,
}) as any;
window.localStorage.setItem('libraryViewMode', 'organized');
window.localStorage.setItem('libraryExpandedGroups', JSON.stringify(['ungrouped', groupId]));
const { LibraryView } = await import('../../electron/renderer/src/views/LibraryView');
const { App } = await import('../../electron/renderer/src/App');
const { WeeklyView } = await import('../../electron/renderer/src/views/WeeklyView');
const { ActionsView } = await import('../../electron/renderer/src/views/ActionsView');
const { SettingsView } = await import('../../electron/renderer/src/views/SettingsView');
const { MeetingDetailView } = await import('../../electron/renderer/src/views/MeetingDetailView');
const { OnboardingView } = await import('../../electron/renderer/src/views/OnboardingView');
const { ToastHost } = await import('../../electron/renderer/src/components/Toasts');
function Fixture(): React.JSX.Element {
  const [view, setView] = useState<NavTarget | 'workspace' | 'detail' | 'onboarding'>('library');
  (window as any).showView = setView;
  if (view === 'workspace') return <App />;
  return <ToastHost><div className="window-drag-strip" /><div className="h-full flex flex-col">
    {view === 'library' ? <LibraryView initialFiltersOpen onOpen={() => setView('detail')} onNav={setView}
      onOpenSearch={() => {}} liveRecording={null} onStartRecording={() => {}} />
      : view === 'weekly' ? <WeeklyView onNav={setView} onOpenMeeting={() => setView('detail')} />
      : view === 'actions' ? <ActionsView onNav={setView} onOpen={() => setView('detail')} />
      : view === 'settings' ? <SettingsView onNav={setView} />
      : view === 'onboarding' ? <OnboardingView onFinished={() => setView('library')} />
      : <MeetingDetailView id="design" onBack={() => setView('library')} />}
  </div></ToastHost>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
