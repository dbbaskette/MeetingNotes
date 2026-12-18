export type NavTarget = 'library' | 'today' | 'people' | 'collections' | 'weekly' | 'actions' | 'settings';

export const TABS: { target: NavTarget; label: string }[] = [
  { target: 'library', label: 'Library' },
  { target: 'today', label: 'Today' },
  { target: 'actions', label: 'Actions' },
  { target: 'people', label: 'People' },
  { target: 'collections', label: 'Collections' },
  { target: 'weekly', label: 'Weekly' },
  { target: 'settings', label: 'Settings' },
];
