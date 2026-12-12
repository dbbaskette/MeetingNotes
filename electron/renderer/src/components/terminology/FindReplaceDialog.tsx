import { useEffect, useMemo, useRef, useState } from 'react';
import type { TermHistory, TermMatch, TermScope } from '../../../../shared/terminology';
import type { TermCandidate } from '../../../../shared/terminology-matcher';
import { api } from '../../ipc/client';
import { ModalShell } from '../ModalShell';
import { SegmentedControl } from '../SegmentedControl';
import { Icon } from '../icons';
import { RememberTerms } from './RememberTerms';
import { CorrectionMatches } from './CorrectionMatches';
import type { CorrectionTarget } from './TerminologyPanel';
import { correctionError, useCorrectionPreview } from './useCorrectionPreview';

type Page = 'find' | 'suggestions' | 'history';
interface Notice {
  message: string;
  query?: string;
  undoId?: string;
  draft?: { before: string; after: string };
}

function historyBatches(history: TermHistory[]) {
  const batches = new Map<string, TermHistory[]>();
  for (const edit of history) {
    const id = edit.batchId ?? edit.id;
    if (!batches.has(id)) batches.set(id, []);
    batches.get(id)!.push(edit);
  }
  return [...batches.values()].reverse();
}

function describe(matches: TermMatch[]) {
  const notes = matches.filter((m) => m.artifact === 'summary').length;
  const transcript = matches.length - notes;
  return [notes && `${notes} in Notes`, transcript && `${transcript} in Transcript`]
    .filter(Boolean)
    .join(' and ');
}

function canRemember(value: string) {
  return value.length <= 80 && value.split(/\s+/).length <= 5 && /\p{L}/u.test(value);
}

export function FindReplaceDialog({
  meetingId,
  artifact,
  version,
  groupId,
  groupName,
  onReload,
  draft,
  onDraft,
  initial,
  suggestions,initialOrdinal,
  initialOffset,
  notesFirst,
  onClose,
}: CorrectionTarget & {
  suggestions?:boolean;
  initial: string;
  initialOrdinal?: number;
  initialOffset?: number;
  onClose: () => void;
}) {
  const [sideBySide,setSideBySide]=useState(true);
  const [page, setPage] = useState<Page>(suggestions?'suggestions':'find');
  const [find, setFind] = useState(initial);
  const [deleting, setDeleting] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [replace, setReplace] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWords, setWholeWords] = useState(true);
  const [scope, setScope] = useState<TermScope>(artifact);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [position, setPosition] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [offer, setOffer] = useState<TermCandidate>();
  const [remember, setRemember] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);
  const isDraft = draft !== undefined;
  const manual = page === 'find';
  const source = manual ? find.trim() : '';
  const replacement = deleting ? '' : replace.trim();
  const { review, error, refresh, input } = useCorrectionPreview(
    meetingId,
    artifact,
    version,
    draft,
    source,
    caseSensitive,
    wholeWords,
    !manual || !!source || isDraft,
  );
  const all = useMemo(() => {
    if (!review || (manual && !source)) return [];
    const results = manual ? review.matches.filter((m) => m.before !== replacement) : review.matches;
    if (!notesFirst || isDraft) return results;
    return [
      ...results.filter((m) => m.artifact === 'summary'),
      ...results.filter((m) => m.artifact !== 'summary'),
    ];
  }, [review, manual, source, replacement, notesFirst, isDraft]);
  const matches = useMemo(
    () => (scope === 'meeting' ? all : all.filter((m) => !m.artifact || m.artifact === scope)),
    [scope, all],
  );
  const selected = useMemo(
    () => new Set(matches.filter((m) => !excluded.has(m.key)).map((m) => m.key)),
    [matches, excluded],
  );
  const total = matches.length;
  // Highlight only text visible in the reader. The authoritative count and
  // replacement ranges always come from the Markdown matcher.
  useEffect(()=>{
    if(!source || !matches.length || !sideBySide || !CSS.highlights)return;
    const ranges:Range[]=[];
    const allowed=new Set(matches.map(match=>match.artifact));
    const terms=new Set(matches.map(m=>m.before).slice(0,32));
    for(const el of document.querySelectorAll('.meeting-reader .summary-content .prose, .meeting-reader .ProseMirror, .meeting-reader [data-correction-line]')){
      const kind=el.hasAttribute('data-correction-line')?'transcript':'summary';
      if(!allowed.has(kind)&&!allowed.has(undefined))continue;
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      for(let node=walker.nextNode();node&&ranges.length<500;node=walker.nextNode()){
        const value=node.textContent??'';
        if(node.parentElement?.closest('code,pre,.quote-time,.reader-assignment'))continue;
        for(const term of terms){
          if(!term)continue;
          let pos=value.indexOf(term);
          while(pos>=0 && ranges.length<500){
            const end=pos+term.length;
            if(!wholeWords||(!/[\p{L}\p{N}_]/u.test(value[pos-1]??'')&&!/[\p{L}\p{N}_]/u.test(value[end]??''))){
              const range=new Range();
              range.setStart(node,pos);
              range.setEnd(node,end);
              ranges.push(range);
            }
            pos=value.indexOf(term,end);
          }
        }
      }
    }
    CSS.highlights.set('correction-preview',new Highlight(...ranges));
    return ()=>{CSS.highlights.delete('correction-preview')};
  },[source,sideBySide,matches,wholeWords]);
  // Retain the selected occurrence until the user navigates or changes the query.
  const initialIndex =
    position === undefined && initialOffset !== undefined
      ? matches.findIndex((m) => m.start === initialOffset)
      : initialOrdinal !== undefined && review
        ? matches.findIndex(
            (m) =>
              m.key ===
              review.matches.filter((hit) => hit.artifact === (notesFirst ? 'summary' : 'transcript'))[
                initialOrdinal
              ]?.key,
          )
        : 0;
  const index = Math.max(0, Math.min(position ?? initialIndex, total - 1));
  const batches = useMemo(() => historyBatches(review?.history ?? []), [review]);
  const notesCount = all.filter((m) => m.artifact === 'summary').length;
  const limited = ['transcript', 'summary'].some(
    (a) => review?.matches.filter((m) => m.artifact === a).length === 2000,
  );
  const canApply = !!review && !busy && !failure && total > 0 && (!manual || deleting || !!replacement);
  const issue = failure || error;
  const allSelected = total === selected.size;
  const verb = deleting ? 'Delete' : 'Replace';
  const action = !manual
    ? 'Apply selected'
    : total === 1
      ? verb
      : allSelected && !limited
        ? verb + ' all'
        : verb + ' selected';

  function emptyMessage() {
    if (manual && !source) return 'Type a word or phrase to see it in context.';
    if (!review) return 'Finding matches…';
    if (!manual) return 'No suggestions from your saved terminology.';
    if (all.length) return 'No matches here. Choose Both to see the other matches.';
    if (review.matches.length) return 'All matches already use that wording.';
    if (notice?.query === source) return 'No more matches in this scope.';
    return 'No matches. Check the spelling or turn off a search option.';
  }

  function resetResults() {
    setPosition(0);
    setExcluded(new Set());
    setFailure(undefined);
  }
  function navigate(delta: number) {
    if (total) setPosition((index + total + delta) % total);
  }
  function changePage(next: Page) {
    setPage(next);
    setDeleting(false);
    setScope(artifact);
    resetResults();
    setRemember(false);
    if (next === 'find') requestAnimationFrame(() => findRef.current?.focus());
  }
  async function apply(chosen: TermMatch[], dismiss = false) {
    if (!canApply || !review || !chosen.length || chosen.some((m) => !selected.has(m.key))) return;
    setBusy(true);
    setOffer(undefined);
    setRemember(false);
    setNotice(undefined);
    try {
      if (draft !== undefined && onDraft) {
        const parts: string[] = [];
        let start = 0;
        for (const m of chosen) {
          if (draft.slice(m.start, m.start + m.before.length) !== m.before)
            throw Error('Your draft changed. Search again.');
          parts.push(draft.slice(start, m.start), replacement);
          start = m.start + m.before.length;
        }
        const after = parts.join('') + draft.slice(start);
        onDraft(after);
        setNotice({
          query: source,
          message: `${deleting ? 'Deleted' : 'Replaced'} ${chosen.length} in your draft. Save notes to keep the changes.`,
          draft: { before: draft, after },
        });
      } else {
        const result = await api.terminology.commit({
          ...input,
          ...(manual ? { replacement, deleteMatches: deleting } : {}),
          revision: review.revision,
          keys: chosen.map((m) => m.key),
          dismiss,
        });
        const prior = new Set(review.history.map((h) => h.id));
        const undoId = result.history.find((h) => !h.undone && !prior.has(h.id))?.id;
        setNotice({
          query: source,
          message: dismiss
            ? `Dismissed ${chosen.length} suggestions.`
            : `${deleting ? 'Deleted' : 'Replaced'} ${describe(chosen)}.`,
          undoId,
        });
        refresh();
        await onReload();
        if (
          manual &&
          wholeWords &&
          !caseSensitive &&
          canRemember(source) &&
          canRemember(replacement) &&
          source !== replacement
        ) {
          const learning = await Promise.all([api.terminology.offers(), api.terminology.list()]).catch(
            () => null,
          );
          if (
            learning?.[0] &&
            !learning[1].some(
              (rule) =>
                rule.source.toLowerCase() === source.toLowerCase() &&
                (rule.groupId === null || rule.groupId === groupId),
            )
          )
            setOffer({ source, replacement });
        }
      }
      setExcluded(new Set());
      setPosition(chosen.length === 1 ? index : 0);
    } catch (e) {
      setFailure(correctionError(e));
    } finally {
      setBusy(false);
    }
  }
  async function undo(id?: string) {
    if (!review || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      if (id) {
        await api.terminology.undo({ meetingId, artifact, historyId: id, revision: review.revision });
        refresh();
        await onReload();
      } else if (notice?.draft && onDraft) {
        if (draft !== notice.draft.after)
          throw Error('Your draft changed. Undo would overwrite newer edits.');
        onDraft(notice.draft.before);
      } else return;
      setOffer(undefined);
      setRemember(false);
      setNotice({ message: 'Replacement undone.' });
      resetResults();
    } catch (e) {
      setFailure(correctionError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      title="Find and replace"
      size="lg"
      busy={busy}
      onClose={onClose}
      className={'correction-dialog overflow-y-auto'+(sideBySide?' compare-source':'')}
    >
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto">Find &amp; Replace</h2>
        <button className="correction-layout btn-secondary" type="button" aria-pressed={sideBySide} disabled={busy} onClick={()=>setSideBySide(value=>!value)}>
          {sideBySide?'Center window':'Side by side'}
        </button>
        {!isDraft && (
          <SegmentedControl<Page>
            label="Correction tools"
            value={page}
            onChange={changePage}
            disabled={busy}
            options={[
              { value: 'find', label: 'Find' },
              { value: 'suggestions', label: 'Suggestions' },
              { value: 'history', label: 'History' },
            ]}
          />
        )}
        <button
          className="correction-icon"
          aria-label="Close find and replace"
          onClick={onClose}
          disabled={busy}
        >
          <Icon name="x" className="w-4 h-4" />
        </button>
      </header>

      {manual && (
        <>
          <div
            className="correction-fields"
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if ((event.metaKey || event.ctrlKey) && matches[index]) void apply([matches[index]!]);
              else navigate(event.shiftKey ? -1 : 1);
            }}
          >
            <label>
              Find
              <input
                ref={findRef}
                data-dialog-initial-focus={initial ? undefined : true}
                value={find}
                maxLength={240}
                readOnly={busy}
                placeholder="Word or phrase"
                spellCheck={false}
                onChange={(e) => {
                  setFind(e.target.value);
                  setDeleting(false);
                  resetResults();
                  setRemember(false);
                  setOffer(undefined);
                  if (!isDraft) setNotice(undefined);
                }}
              />
            </label>
            <Icon name="arrow-right" className="w-4 h-4 text-ink-muted" />
            <label>
              Replace with
              <input
                data-dialog-initial-focus={initial ? true : undefined}
                value={deleting ? '' : replace}
                disabled={deleting}
                maxLength={240}
                readOnly={busy}
                placeholder={deleting ? 'Remove matched text' : 'Correct wording'}
                spellCheck={false}
                onChange={(e) => {
                  setReplace(e.target.value);
                  setRemember(false);
                  setOffer(undefined);
                }}
              />
            </label>
          </div>
          <div className="correction-options">
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={caseSensitive}
                onChange={(e) => {
                  setCaseSensitive(e.target.checked);
                  resetResults();
                }}
              />
              Match case
            </label>
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={wholeWords}
                onChange={(e) => {
                  setWholeWords(e.target.checked);
                  resetResults();
                }}
              />
              Whole words
            </label>
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={deleting}
                onChange={(e) => {
                  setDeleting(e.target.checked);
                  setOffer(undefined);
                  setRemember(false);
                }}
              />
              Delete matches
            </label>
            {isDraft && <strong className="ml-auto text-brand-indigo">Notes draft only</strong>}
          </div>
        </>
      )}

      {page !== 'history' && !isDraft && artifact === 'meeting' && (
        <div className="flex items-center flex-wrap gap-3">
          <span className="text-xs text-ink-muted">Search in</span>
          <SegmentedControl<TermScope>
            label="Search in"
            disabled={busy}
            value={scope}
            onChange={(value) => {
              setScope(value);
              setPosition(0);
            }}
            options={(
              [
                ['meeting', 'Both', all.length],
                ['summary', 'Notes', notesCount],
                ['transcript', 'Transcript', all.length - notesCount],
              ] as const
            ).map(([value, label, count]) => ({
              value,
              label: (
                <>
                  {label}
                  {review && (source || !manual) ? (
                    <span className="ml-1.5 tabular-nums opacity-75">{count}</span>
                  ) : null}
                </>
              ),
            }))}
          />
        </div>
      )}
      {review?.previousCorrections && (
        <p className="text-xs text-status-warnText">
          The transcript changed. Review earlier corrections before applying new ones.
        </p>
      )}
      {notice && (
        <div className="correction-notice">
          <span role="status" className="mr-auto">
            {notice.message}
          </span>
          {offer && !remember && (
            <button disabled={busy} onClick={() => setRemember(true)}>
              Remember…
            </button>
          )}
          {(notice.undoId || notice.draft) && page !== 'history' && (
            <button disabled={busy || !review} onClick={() => void undo(notice.undoId)}>
              Undo
            </button>
          )}
        </div>
      )}
      {remember && offer && (
        <RememberTerms
          candidates={[offer]}
          groupId={groupId}
          groupName={groupName}
          onClose={() => {
            setOffer(undefined);
            setRemember(false);
          }}
        />
      )}
      {issue && (
        <p className="text-sm text-danger-text" role="alert">
          {issue}{' '}
          <button
            className="underline"
            disabled={busy}
            onClick={() => {
              resetResults();
              refresh();
            }}
          >
            Refresh matches
          </button>
        </p>
      )}

      {page === 'history' ? (
        <div className="correction-list">
          <input
            className="input w-full"
            type="search"
            aria-label="Search replacement history"
            placeholder="Search replaced or corrected wording"
            value={historySearch}
            onChange={(event) => setHistorySearch(event.target.value)}
          />
          {review && !batches.length && (
            <p className="correction-empty">No saved replacements in this meeting yet.</p>
          )}
          {batches
            .filter((batch) =>
              batch.some((item) =>
                (item.before + ' ' + item.after).toLowerCase().includes(historySearch.trim().toLowerCase()),
              ),
            )
            .map((batch) => {
              const first = batch[0]!;
              return (
                <div
                  key={first.id}
                  className="flex items-center gap-3 p-3 border-b border-surface-border text-sm"
                >
                  <div className="flex-1 min-w-0 break-words">
                    {[...new Set(batch.map((m) => m.before + ' → ' + (m.after || 'Deleted')))].join(', ')}
                    <div className="text-xs text-ink-muted">{describe(batch)}</div>
                  </div>
                  <button
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      changePage('find');
                      setFind(first.before);
                      setReplace(first.after);
                      setNotice(undefined);
                      setOffer(undefined);
                    }}
                  >
                    Use again
                  </button>
                  {first.undone ? (
                    <span className="text-xs text-ink-muted">Undone</span>
                  ) : (
                    <button className="btn-secondary" disabled={busy} onClick={() => void undo(first.id)}>
                      Undo
                    </button>
                  )}
                </div>
              );
            })}
        </div>
      ) : (
        <>
          {total > 0 && (
            <div className="correction-selection">
              <label>
                <input
                  type="checkbox"
                  checked={allSelected}
                  disabled={busy}
                  ref={(node) => {
                    if (node) node.indeterminate = selected.size > 0 && !allSelected;
                  }}
                  onChange={(e) => {
                    const next = new Set(excluded);
                    for (const match of matches) {
                      if (e.target.checked) next.delete(match.key);
                      else next.add(match.key);
                    }
                    setExcluded(next);
                  }}
                />
                Select all
              </label>
              <span className="text-ink-muted">{selected.size} selected</span>
              <span role="status" className="ml-auto tabular-nums">
                {index + 1} of {total}
              </span>
              <button
                className="correction-icon"
                aria-label="Previous match"
                title="Previous match (Shift + Enter)"
                disabled={total < 2 || busy}
                onClick={() => navigate(-1)}
              >
                <Icon name="chevron-left" className="w-4 h-4" />
              </button>
              <button
                className="correction-icon"
                aria-label="Next match"
                title="Next match (Enter)"
                disabled={total < 2 || busy}
                onClick={() => navigate(1)}
              >
                <Icon name="chevron-right" className="w-4 h-4" />
              </button>
            </div>
          )}
          {total ? (
            <CorrectionMatches
              matches={matches}
              index={index}
              selected={selected}
              replacement={manual ? (deleting ? 'Delete' : replacement) : undefined}
              busy={busy}
              onFocusMatch={setPosition}
              onToggle={(key) => {
                const next = new Set(excluded);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                setExcluded(next);
              }}
            />
          ) : (
            !issue && (
              <p role="status" className="correction-empty">
                {emptyMessage()}
              </p>
            )
          )}
          {limited && (
            <p className="text-xs text-status-warnText">
              Showing the first 2,000 matches per document. Review again after replacing these.
            </p>
          )}
        </>
      )}
      <footer>
        <p className="flex-1 text-xs text-ink-muted">
          {page === 'history'
            ? 'Undo restores a group of changes together.'
            : isDraft
              ? 'Changes stay in the draft until you save.'
              : 'Changes save to this meeting. You can undo them in History.'}
        </p>
        {page === 'history' ? (
          <button className="btn-secondary" onClick={onClose} disabled={busy}>
            Done
          </button>
        ) : (
          <>
            {manual ? (
              total > 1 && (
                <button
                  className="btn-secondary"
                  title={verb + ' the highlighted match (⌘ Enter)'}
                  disabled={!canApply || !selected.has(matches[index]?.key ?? '')}
                  onClick={() => void apply([matches[index]!])}
                >
                  {verb} this
                </button>
              )
            ) : (
              <button
                className="btn-secondary"
                disabled={!canApply || !selected.size}
                onClick={() =>
                  void apply(
                    matches.filter((m) => selected.has(m.key)),
                    true,
                  )
                }
              >
                Dismiss selected
              </button>
            )}
            <button
              className={manual && deleting ? 'btn-primary !bg-danger-solid' : 'btn-primary'}
              disabled={!canApply || !selected.size}
              onClick={() => void apply(matches.filter((m) => selected.has(m.key)))}
            >
              {busy
                ? 'Updating…'
                : `${action}${selected.size && (!manual || total > 1) ? ' (' + selected.size + ')' : ''}`}
            </button>
          </>
        )}
      </footer>
    </ModalShell>
  );
}
