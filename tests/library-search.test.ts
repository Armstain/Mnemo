import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useLibrarySearch, type FilterStatus } from '@/hooks/use-library-search';
import type { ItemStatus, MnemoItem, ThreadKind } from '@/types/mnemo';

vi.mock('@/lib/search', () => ({ hybridSearch: vi.fn() }));

const statuses: ItemStatus[] = ['active', 'paused', 'completed', 'archived'];
const items = statuses.map((status) => ({
  id: status, status, title: 'Checkout', content: 'Mobile', category: 'work',
  kind: status === 'paused' ? 'task' : 'project', tags: [], links: [],
  createdAt: 1, updatedAt: 1, type: 'note',
})) as MnemoItem[];

function results(status: FilterStatus, kind?: ThreadKind) {
  function Search() {
    const { filteredItems } = useLibrarySearch({
      items, entries: [], query: 'checkout', category: 'all', status, kind, ai: false,
    });
    return filteredItems.map((item) => item.id).sort().join(',');
  }
  return renderToString(createElement(Search));
}

it('finds finished and archived threads in All, with paused threads still open', () => {
  expect(results('all')).toBe('active,archived,completed,paused');
  expect(results('open')).toBe('active,paused');
  expect(results('completed')).toBe('completed');
  expect(results('archived')).toBe('archived');
});

it('combines status and thread kind when ranking matches', () => {
  expect(results('open', 'task')).toBe('paused');
  expect(results('open', 'project')).toBe('active');
  expect(results('completed', 'task')).toBe('');
});
