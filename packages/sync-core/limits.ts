// Indexed journals write sealed bodies once. Keep a bounded working set for
// replay on low-memory phones and a single atomic baseline for key rotation.
export const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
export const PORTABLE_LIMIT = 2 * MAX_HISTORY_BYTES + 128 * 1024;
export const MAX_HISTORY_PACKETS = 512;
export const MAX_RECORDS = 2048;

export function fitsHistory(packets: readonly { bytes: Uint8Array }[]) {
  return packets.length <= MAX_HISTORY_PACKETS &&
    packets.reduce((total, packet) => total + packet.bytes.length, 0) <= MAX_HISTORY_BYTES;
}
