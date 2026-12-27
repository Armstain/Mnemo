import { generateId } from '@/lib/ids';
import type { Block } from '@/types/mnemo';

// IDs are scoped to an entry. Preserve explicit identities through reordering,
// then match unchanged blocks before matching edits which rebuilt a block.
export function identifyBlocks(blocks: Block[], previous: Block[] = []): Block[] {
  const used = new Set<string>();
  const ids = blocks.map(({ blockId }) => {
    if (!blockId || used.has(blockId)) return;
    used.add(blockId);
    return blockId;
  });
  const available = previous.filter(b => b.blockId && !used.has(b.blockId));
  const content = ({ blockId, ...block }: Block) => JSON.stringify(block);
  for (const exact of [true, false]) {
    blocks.forEach((block, i) => {
      if (ids[i]) return;
      const index = available.findIndex(old => old.kind === block.kind &&
        (exact ? content(old) === content(block) :
          block.kind !== 'image' && block.kind !== 'link' &&
          available.filter(b => b.kind === block.kind).length === 1 &&
          blocks.filter((b, j) => b.kind === block.kind && !ids[j]).length === 1));
      if (index < 0) return;
      const id = available.splice(index, 1)[0].blockId!;
      if (!used.has(id)) {
        used.add(id);
        ids[i] = id;
      }
    });
  }
  return blocks.map((block, i) => {
    let id = ids[i];
    while (!id || (!ids[i] && used.has(id))) id = generateId('b');
    used.add(id);
    return id === block.blockId ? block : { ...block, blockId: id };
  });
}
