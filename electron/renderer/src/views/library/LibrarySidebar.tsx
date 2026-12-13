import type { ReactNode } from 'react';
import { Icon } from '../../components/icons';
import logoUrl from '../../assets/logo.png';
import type { NavTarget } from '../../components/AppNav';

export function LibrarySidebar({
  screen,
  groupId,
  groups,
  record,
  changeGroup,
  onOpenSearch,
  onCreate,
  onTrash,
  onNav,
}: {
  screen: NavTarget;
  groupId: string | null | undefined;
  groups: readonly { id: string; name: string }[];
  record: ReactNode;
  changeGroup: (id: string | null | undefined) => void;
  onOpenSearch: () => void;
  onCreate: () => void;
  onTrash?: () => void;
  onNav: (screen: NavTarget) => void;
}) {
  return (
    <aside className="library-sidebar">
      <div className="library-brand">
        <img src={logoUrl} alt="" />
        MeetingNotes
      </div>
      {record}
      <nav aria-label="Workspace">
        <button
          aria-current={screen === 'library' && groupId === undefined ? 'page' : undefined}
          onClick={() => changeGroup(undefined)}
        >
          <Icon name="library" />
          Library
        </button>
        <button onClick={onOpenSearch}>
          <Icon name="search" />
          Search <kbd>⌘K</kbd>
        </button>
        <button
          aria-current={screen === 'today' ? 'page' : undefined}
          onClick={() => onNav('today')}
        >
          <svg
            width="16"
            height="16"
            fill="none"
            viewBox="0 0 20 20"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="4" />
            <path d="M10 1v3m0 12v3M1 10h3m12 0h3M4 4l2 2m8 8 2 2M4 16l2-2m8-8 2-2" />
          </svg>
          Today
        </button>
        <button
          aria-current={screen === 'actions' ? 'page' : undefined}
          onClick={() => onNav('actions')}
        >
          <Icon name="tasks" />
          Actions
        </button>
        <button
          aria-current={screen === 'people' ? 'page' : undefined}
          onClick={() => onNav('people')}
        >
          <Icon name="user" />
          People
        </button>
        <button
          aria-current={screen === 'collections' ? 'page' : undefined}
          onClick={() => onNav('collections')}
        >
          <Icon name="collections" />
          Collections
        </button>
        <button
          aria-current={screen === 'weekly' ? 'page' : undefined}
          onClick={() => onNav('weekly')}
        >
          <Icon name="calendar" />
          Weekly
        </button>
      </nav>
      <div className="group-label">
        Groups
        <button
          aria-label="New group"
          onClick={() => {
            onCreate();
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
      <nav className="sidebar-groups" aria-label="Meeting groups">
        {[...groups, { id: null, name: 'Ungrouped' }].map((group) => (
          <button
            key={group.id ?? 'ungrouped'}
            title={group.name}
            aria-current={screen === 'library' && groupId === group.id ? 'page' : undefined}
            onClick={() => changeGroup(group.id)}
          >
            <Icon name="folder" />
            <span className="truncate">{group.name}</span>
          </button>
        ))}
      </nav>
      <nav className="mt-auto" aria-label="Library tools">
        {onTrash && (
          <button onClick={onTrash}>
            <Icon name="bin" />
            Recently deleted
          </button>
        )}
        <button
          aria-current={screen === 'settings' ? 'page' : undefined}
          onClick={() => onNav('settings')}
        >
          <Icon name="sliders" />
          Settings
        </button>
      </nav>
    </aside>
  );
}
