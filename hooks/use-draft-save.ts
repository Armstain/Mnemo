import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { entryOnDisk } from '@/lib/db';
import { AppState } from 'react-native';
import { storeDraft, type WriteDraft } from '@/lib/write-drafts';

export function useDraftSave(key: string, draft: WriteDraft) {
  const latest = useRef(draft);
  const finished = useRef(false);
  const [failed, setFailed] = useState(false);

  const flush = useCallback(() => {
    if (finished.current) return;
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

  const finish = async (discard: boolean, savedId?: string) => {
    if (finished.current) return false;
    finished.current = true;
    try {
      if (savedId && !(await entryOnDisk(savedId))) {
        await storeDraft(key, latest.current);
        return false;
      }
      await storeDraft(key, discard ? null : latest.current);
      return true;
    } catch {
      finished.current = false;
      setFailed(true);
      return false;
    }
  };
  return { failed, finish };
}
