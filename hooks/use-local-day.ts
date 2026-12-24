import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { addDays, startOfDay } from '@/utils/time';

/** Screens stay mounted across tab changes, midnight and time zone changes. */
export function useLocalDay() {
  const [today, setToday] = useState(() => startOfDay(new Date()).getTime());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      const day = startOfDay(now);
      setToday(day.getTime());
      timer = setTimeout(refresh, addDays(day, 1).getTime() - now.getTime() + 100);
    };
    refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, []);
  return today;
}
