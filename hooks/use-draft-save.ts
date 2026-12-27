import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CaptureOptions } from '@/types/store';
import { AppState } from 'react-native';
import { storeDraft, type WriteDraft } from '@/lib/write-drafts';

export function useDraftSave(key: string, draft: WriteDraft) {
  const latest = useRef(draft);
  const finished = useRef(false);
  const staged = useRef<WriteDraft | null>(null);
  const [failed, setFailed] = useState(false);

  const flush = useCallback(() => {
    if (finished.current || latest.current === staged.current) return;
    return storeDraft(key, latest.current).then(() => setFailed(false), () => setFailed(true));
  }, [key]);

  useLayoutEffect(() => {
    latest.current = draft;
    const timer = setTimeout(flush, 300);
    return () => clearTimeout(timer);
  }, [draft, flush]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void flush();
    });
    return () => {
      sub.remove();
      void flush();
    };
  }, [flush]);

  // Freeze autosave while SQLite consumes this exact draft. A forced
  // close before commit leaves the full editor contents on disk.
  const commit = async <T,>(save: (draft: NonNullable<CaptureOptions['draft']>) => Promise<T>) => {
    if (finished.current) return;
    finished.current = true;
    try {
      const snapshot = latest.current;
      await storeDraft(key, snapshot);
      staged.current = snapshot;
      setFailed(false);
      return await save({ destination: key, payload: JSON.stringify(snapshot) });
    } catch (error) {
      finished.current = false;
      if (staged.current !== latest.current) setFailed(true);
      throw error;
    }
  };

  const finish = async (discard: boolean) => {
    if (finished.current) return false;
    finished.current = true;
    try {
      await storeDraft(key, discard ? null : latest.current);
      return true;
    } catch {
      finished.current = false;
      setFailed(true);
      return false;
    }
  };
  return { failed, finish, commit };
}
