import type { ImageBlock } from '@/lib/images';
import { Platform } from 'react-native';

// What another app just shared in, handed from the share listener
// (components/ShareIntake) to the Save screen (app/share.tsx).

export interface IncomingShare {
  text?: string;
  url?: string;
  /** The page title the other app sent along, if any. */
  title?: string;
  /** Local copies of shared photos, as the share gave them. */
  photos: { uri: string; mimeType?: string }[];
}

// One slot per source keeps the original order and avoids copying successes twice.
export async function copySharedPhotos(
  photos: IncomingShare['photos'],
  previous: (ImageBlock | undefined)[],
  keep: (uri: string) => Promise<ImageBlock>,
) {
  const next = [...previous];
  for (const [index, photo] of photos.entries()) {
    if (next[index]) continue;
    try {
      next[index] = await keep(photo.uri);
    } catch {
      next[index] = undefined;
    }
  }
  return next;
}

let pending: IncomingShare | null = null;

export function setIncomingShare(share: IncomingShare): void {
  pending = share;
}

/** Takes the waiting share (once). */
export function takeIncomingShare(): IncomingShare | null {
  const share = pending ?? testShare();
  pending = null;
  return share;
}

// Lets the web build's tests stand in for a share sheet: a share put in
// sessionStorage survives the page load that opens the Save screen.
function testShare(): IncomingShare | null {
  if (!__DEV__ || Platform.OS !== 'web' || typeof sessionStorage === 'undefined') return null;
  const raw = sessionStorage.getItem('mnemo-test-share');
  sessionStorage.removeItem('mnemo-test-share');
  return raw ? (JSON.parse(raw) as IncomingShare) : null;
}
