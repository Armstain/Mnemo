// No note data is passed to lifecycle listeners.
export type SyncEvent = 'local' | 'manual' | 'ready' | 'settings' | 'status' | 'import';
const listeners = new Set<(event: SyncEvent) => void>();
export function onSyncEvent(listener: (event: SyncEvent) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function syncEvent(event: SyncEvent) {
  for (const listener of listeners) {
    // An unmounting view cannot invalidate a committed transaction.
    try { listener(event); } catch {}
  }
}
