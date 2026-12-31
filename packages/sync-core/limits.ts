// What one device holds at a time, not what a notebook may go through. Older
// changes are folded into a baseline (see baseline.ts) well before this. Only
// changes that have never reached Drive, and the notes themselves, use it up.
export const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
export const PORTABLE_LIMIT = 2 * MAX_HISTORY_BYTES + 256 * 1024;
export const MAX_HISTORY_PACKETS = 1024;
// Fold once this many confirmed changes have built up.
export const FOLD_PACKETS = 256;
// Originals stay on Drive. Listing them is the only cost of a long history.
export const MAX_DRIVE_FILES = 20000;
export const MAX_RECORDS = 2048;

export function fitsHistory(packets: readonly { bytes: Uint8Array }[]) {
  return packets.length <= MAX_HISTORY_PACKETS &&
    packets.reduce((total, packet) => total + packet.bytes.length, 0) <= MAX_HISTORY_BYTES;
}
