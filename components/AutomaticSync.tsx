import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { usePathname } from 'expo-router';
import * as Network from 'expo-network';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { onSyncEvent, syncEvent } from '@/lib/sync/events';
import { automaticEnabled } from '@/lib/sync/pilot';
import { scheduler } from '@/lib/sync/scheduler';
import { runAutomatic, scheduleAndroid } from '@/lib/sync/worker';

export function AutomaticSync() {
  const { isLoaded, reloadAfterSync, pendingDelete } = useMnemoStore();
  const path = usePathname();
  const ready = !pendingDelete && (path === '/' || path === '/library');
  const safe = useRef(ready);
  const reload = useRef(reloadAfterSync);
  useEffect(() => { if (!safe.current && ready) syncEvent('ready'); safe.current = ready; reload.current = reloadAfterSync; }, [ready, reloadAfterSync]);
  useEffect(() => {
    if (!isLoaded) return;
    let live = true;
    let enabled = false;
    let revision = 0;
    let network: ReturnType<typeof Network.addNetworkStateListener> | undefined;
    const foreground = scheduler(() => runAutomatic(() => safe.current && live));
    const wake = () => {
      if (enabled && AppState.currentState === 'active') foreground.start();
      else foreground.stop();
    };
    async function configure() {
      const id = ++revision;
      const active = await automaticEnabled().catch(() => false);
      if (!live || id !== revision) return;
      enabled = active;
      network?.remove();
      if (active) network = Network.addNetworkStateListener(state => {
        if (state.isConnected && state.isInternetReachable !== false) wake();
        else foreground.stop();
      });
      wake();
      await scheduleAndroid(active).catch(() => {});
    }
    const off = onSyncEvent(event => {
      if (event === 'settings') void configure();
      if (event === 'local' && enabled) foreground.edit();
      if (event === 'import') reload.current();
      if (event === 'manual' || event === 'ready') wake();
    });
    const state = AppState.addEventListener('change', wake);
    void configure();
    return () => { live = false; off(); state.remove(); network?.remove(); foreground.stop(); };
  }, [isLoaded]);
  return null;
}
