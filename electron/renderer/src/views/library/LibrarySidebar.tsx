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
  onCreate,
  onTrash,
  onNav,
}: {
  screen: NavTarget;
  groupId: string | null | undefined;
  groups: readonly { id: string; name: string }[];
  record: ReactNode;
  changeGroup: (id: string | null | undefined) => void;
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
        <button aria-current={screen === 'actions' ? 'page' : undefined} onClick={() => onNav('actions')}>
          <Icon name="tasks" />
          Actions
        </button>
        <button aria-current={screen === 'weekly' ? 'page' : undefined} onClick={() => onNav('weekly')}>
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
        <button aria-current={screen === 'settings' ? 'page' : undefined} onClick={() => onNav('settings')}>
          <Icon name="sliders" />
          Settings
        </button>
      </nav>
    </aside>
  );
}
