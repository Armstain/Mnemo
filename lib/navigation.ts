import { router } from 'expo-router';

import { haptic } from '@/lib/haptics';
import { threadHref } from '@/lib/routes';

export const openThread = (id: string, from?: 'library' | 'review') => router.push(threadHref(id, from));

export const swapToThread = (id: string) => router.replace(threadHref(id));

export function openSaved(saved: { threadId: string }, returnTo?: string) {
  haptic.success();
  // Pop an update to preserve the existing thread, its origin and the list behind it.
  if (returnTo === saved.threadId && router.canGoBack()) router.back();
  else swapToThread(saved.threadId);
}
