import { useEffect, useRef, useState } from 'react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Markdown } from '@tiptap/markdown';
import { micromark } from 'micromark';

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  fallback: () => void;
  saving: boolean;
}

// Notes may contain arbitrary imported Markdown. Decline lossy conversions
// before the user starts typing. No source rewrite on mount or mere focus.
function comparable(source: string) {
  return micromark(source).trim();
}

// Keep tables, raw HTML, reference definitions and embedded images in source
// mode even if this Markdown parser treats them as ordinary paragraph text.
function needsSource(source: string) {
  return /(^ {0,3}\[[^\n]+\]:|!\[|<\/?[a-z][^>]*>|^\s*\|?\s*:?-+:?\s*\|\s*:?-+)/im.test(source);
}

const tools = [
  ['heading', 'Heading', 'H2', (e: Editor) => e.chain().focus().toggleHeading({ level: 2 }).run()],
  ['bold', 'Bold', 'B', (e: Editor) => e.chain().focus().toggleBold().run()],
  ['italic', 'Italic', 'I', (e: Editor) => e.chain().focus().toggleItalic().run()],
  ['bulletList', 'Bullet list', '• List', (e: Editor) => e.chain().focus().toggleBulletList().run()],
  ['orderedList', 'Numbered list', '1. List', (e: Editor) => e.chain().focus().toggleOrderedList().run()],
  ['taskList', 'Checklist', '☑ Tasks', (e: Editor) => e.chain().focus().toggleTaskList().run()],
  ['blockquote', 'Quote', '“ Quote', (e: Editor) => e.chain().focus().toggleBlockquote().run()],
] as const;

export default function RichNotesEditor(props: Props) {
  const element = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const instance = useRef<Editor | null>(null);
  const source = useRef(props.value);
  const [active, setActive] = useState('');
  useEffect(() => {
    let editor: Editor | undefined;
    try {
      if (needsSource(source.current)) {
        current.current.fallback();
        return;
      }
      editor = new Editor({
        element: element.current!,
        extensions: [
          StarterKit.configure({ link: { openOnClick: false, autolink: false }, underline: false }),
          TaskList,
          TaskItem.configure({ nested: true }),
          Markdown,
        ],
        content: source.current,
        contentType: 'markdown',
        injectCSS: false,
        editorProps: {
          attributes: {
            class: 'prose prose-sm max-w-none',
            role: 'textbox',
            'aria-label': 'Formatted notes',
            'aria-multiline': 'true',
          },
          handleKeyDown: (_, event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              current.current.onSave();
              return true;
            }
            return false;
          },
        },
        onTransaction: ({ editor }) =>
          setActive(
            tools
              .filter(([key]) => editor.isActive(key))
              .map(([key]) => key)
              .join(' '),
          ),
        onUpdate: ({ editor }) => {
          const text = editor.getMarkdown();
          source.current = text;
          current.current.onChange(text);
        },
      });
      if (comparable(source.current) !== comparable(editor.getMarkdown())) {
        editor.destroy();
        current.current.fallback();
        return;
      }
      instance.current = editor;
    } catch {
      editor?.destroy();
      current.current.fallback();
      return;
    }
    return () => {
      editor?.destroy();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    const editor = instance.current;
    if (!editor) return;
    if (editor.isEditable === props.saving) editor.setEditable(!props.saving, false);
    if (props.value === source.current) return;
    // Undo, revert, or find/replace changed the Markdown outside ProseMirror.
    source.current = props.value;
    try {
      if (needsSource(props.value)) {
        current.current.fallback();
        return;
      }
      editor.commands.setContent(props.value, { contentType: 'markdown', emitUpdate: false });
      if (comparable(props.value) !== comparable(editor.getMarkdown())) current.current.fallback();
    } catch {
      current.current.fallback();
    }
  }, [props.value, props.saving]);
  return (
    <div className="rich-editor">
      <div className="format-tools" role="group" aria-label="Formatting">
        {tools.map(([type, label, icon, run]) => (
          <button
            type="button"
            key={type}
            data-format={type}
            disabled={props.saving}
            aria-pressed={active.split(' ').includes(type)}
            title={label}
            aria-label={label}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (instance.current) run(instance.current);
            }}
          >
            {icon}
          </button>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          disabled={props.saving}
          title="Undo"
          aria-label="Undo formatting or typing"
          onClick={() => instance.current?.chain().focus().undo().run()}
        >
          ↶
        </button>
        <button
          type="button"
          disabled={props.saving}
          title="Redo"
          aria-label="Redo formatting or typing"
          onClick={() => instance.current?.chain().focus().redo().run()}
        >
          ↷
        </button>
      </div>
      <div ref={element} />
    </div>
  );
}
