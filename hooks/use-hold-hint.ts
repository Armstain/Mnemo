import { useEffect } from 'react';
import { storage } from '@/lib/storage';
import { createValueStore } from '@/lib/value-store';

const KEY = 'mnemo-hint-hold-done';
const visible = createValueStore(false);
let retired = false;

export function useHoldHint() {
  useEffect(() => {
    storage.get(KEY).then((seen) => {
      if (!retired && !seen) visible.set(true);
    }).catch(() => {});
  }, []);
  return visible.useValue();
}

export function retireHoldHint() {
  if (retired) return;
  retired = true;
  visible.set(false);
  void storage.set(KEY, '1').catch(() => {});
}
