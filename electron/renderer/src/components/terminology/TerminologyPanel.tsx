import { useEffect, useRef, useState } from 'react';
import type { TermScope } from '../../../../shared/terminology';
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
}

function selectedText(root: HTMLElement): SelectionSeed | null {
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
  return { text, offset: inEditor ? editor.selectionStart + raw.length - raw.trimStart().length : undefined };
}

export function TerminologyPanel({
  disabled,
  transcriptFind,
  ...target
}: CorrectionTarget & {
  disabled?: boolean;
  transcriptFind?: string;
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
      setInitial(selectedText(button) ?? { text: search });
    }
    document.addEventListener('keydown', shortcut, true);
    return () => document.removeEventListener('keydown', shortcut, true);
  }, [blocked, transcriptFind, search]);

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
          selection.current = selectedText(e.currentTarget);
        }}
        onClick={(e) => {
          setInitial(selection.current ?? selectedText(e.currentTarget) ?? { text: search });
          selection.current = null;
        }}
      >
        <IconLabel icon="search">Find &amp; Replace</IconLabel>
      </button>
      {!blocked && initial !== null && (
        <FindReplaceDialog
          {...target}
          initial={initial.text}
          initialOffset={initial.offset}
          onClose={() => setInitial(null)}
        />
      )}
    </>
  );
}
