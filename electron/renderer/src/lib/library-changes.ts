// Mutations made from the list can affect the open reader, even when its
// meeting is outside the current page or group. No timer or extra polling.
type Change = { ids: readonly string[]; deleted?: boolean };
const listeners = new Set<(change: Change) => void>();

export function onLibraryChange(listener: (change: Change) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function libraryChanged(change: Change): void {
  for (const listener of listeners) listener(change);
}
