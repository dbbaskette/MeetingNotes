import { useEffect, useRef, useState } from 'react';
import type { TermScope } from '../../../../shared/terminology';
import { parseTranscript } from '../../lib/transcript-lines';
import { findManualTerms } from '../../../../shared/terminology-matcher';
import { IconLabel } from '../icons';
import { FindReplaceDialog } from './FindReplaceDialog';

export interface CorrectionTarget {
  meetingId: string;
  artifact: TermScope;
  version: string | null;
  groupId: string | null;
  groupName: string | null;
  onReload: () => Promise<void>;
  notesFirst?: boolean;
  draft?: string;
  onDraft?: (text: string) => void;
}

interface SelectionSeed {
  text: string;
  offset?: number;
  ordinal?: number;
  suggestions?:boolean;
}

function selectedText(root: HTMLElement, transcriptText?: string): SelectionSeed | null {
  const panel = root.closest('#detail-tabpanel') ?? root.parentElement;
  const editor = panel?.querySelector<HTMLTextAreaElement>('textarea:not(#personal-notes)');
  const selection = window.getSelection();
  const inEditor = editor && editor.selectionStart !== editor.selectionEnd;
  const raw = inEditor
    ? editor.value.slice(editor.selectionStart, editor.selectionEnd)
    : selection?.anchorNode && panel?.contains(selection.anchorNode)
      ? selection.toString()
      : '';
  const text = raw.trim().replace(/\s+/g, ' ');
  if (!text || text.length > 240) return null;
  if (!inEditor && selection?.rangeCount) {
    const selected = selection.getRangeAt(0);
    const node = selected.startContainer.parentElement;
    const block = node?.closest<HTMLElement>(
      '[data-correction-line],.summary-content .prose,.rich-editor .ProseMirror',
    );
    if (block && block.contains(selected.endContainer)) {
      const before = document.createRange();
      before.selectNodeContents(block);
      before.setEnd(selected.startContainer, selected.startOffset);
      const fragment = before.cloneContents();
      fragment.querySelectorAll('code,pre').forEach((el) => el.remove());
      // textContent alone joins adjacent blocks, hiding whole-word matches at line ends.
      fragment.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,br,div').forEach(el=>el.append(' '));
      const prefix = fragment.textContent ?? '';
      const lines = transcriptText
        ? parseTranscript(transcriptText)
            .lines.slice(0, Number(block.dataset.correctionLine))
            .map((l) => l.text)
        : [];
      const ordinal = findManualTerms([...lines, prefix], { source: text }).length;
      return { text, ordinal };
    }
  }
  return { text, offset: inEditor ? editor.selectionStart + raw.length - raw.trimStart().length : undefined };
}

export function TerminologyPanel({
  disabled,
  transcriptText,
  transcriptFind,
  ...target
}: CorrectionTarget & {
  disabled?: boolean;
  transcriptFind?: string;
  transcriptText?: string;
}): React.JSX.Element {
  const [initial, setInitial] = useState<SelectionSeed | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selection = useRef<SelectionSeed | null>(null);
  const search = transcriptFind && transcriptFind.length <= 240 ? transcriptFind : '';
  const blocked = disabled || (!target.version && target.draft === undefined);
  useEffect(() => {
    if (blocked) setInitial(null);
    function shortcut(event: KeyboardEvent) {
      const button = trigger.current;
      if (
        !button?.getClientRects().length ||
        blocked ||
        event.isComposing ||
        document.querySelector('[aria-modal="true"]') ||
        !(event.metaKey || event.ctrlKey)
      )
        return;
      const find = event.code === 'KeyF' || event.key.toLowerCase() === 'f';
      // Keep plain ⌘F in the transcript as a way to seek the recording.
      if (
        !(find && (event.altKey || transcriptFind === undefined)) &&
        !(event.ctrlKey && event.key.toLowerCase() === 'h')
      )
        return;
      if (
        (event.target as HTMLElement | null)?.closest?.('.library-browser input, .library-browser textarea')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setInitial(selectedText(button, transcriptText) ?? { text: search });
    }
    function suggestions(){
      if(!blocked&&trigger.current?.getClientRects().length)setInitial({text:'',suggestions:true});
    }
    window.addEventListener('mn:review-suggestions',suggestions);
    document.addEventListener('keydown', shortcut, true);
    return () => {document.removeEventListener('keydown', shortcut, true);window.removeEventListener('mn:review-suggestions',suggestions);};
  }, [blocked, transcriptFind, search, transcriptText]);

  return (
    <>
      <button
        type="button"
        ref={trigger}
        disabled={blocked}
        aria-haspopup="dialog"
        title={
          blocked ? 'Finish processing or save your notes before replacing text.' : 'Find and replace (⌥⌘F)'
        }
        className="btn-secondary find-replace-trigger"
        onPointerDown={(e) => {
          selection.current = selectedText(e.currentTarget, transcriptText);
        }}
        onClick={(e) => {
          setInitial(selection.current ?? selectedText(e.currentTarget, transcriptText) ?? { text: search });
          selection.current = null;
        }}
      >
        <IconLabel icon="search">Find &amp; Replace</IconLabel>
      </button>
      {!blocked && initial !== null && (
        <FindReplaceDialog
          {...target}
          suggestions={initial.suggestions} initial={initial.text}
          initialOffset={initial.offset}
          initialOrdinal={initial.ordinal}
          onClose={() => setInitial(null)}
        />
      )}
    </>
  );
}
