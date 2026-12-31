// One phone checkpoint stores hex-encoded packets, IDs, cursor and queues
// in a single SQLite row. Leave room for the metadata below 1,500,000 bytes.
export const MAX_HISTORY_BYTES = 700000;
export const MAX_HISTORY_PACKETS = 512;
export const MAX_RECORDS = 2048;

export function fitsHistory(packets: readonly { bytes: Uint8Array }[]) {
  return packets.length <= MAX_HISTORY_PACKETS &&
    packets.reduce((total, packet) => total + packet.bytes.length, 0) <= MAX_HISTORY_BYTES;
}
