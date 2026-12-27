import { commitEdits, type NotebookEdit } from '@/lib/db';
import { logError } from '@/lib/errors';

type Action = { edits: NotebookEdit[]; effects: Map<string, () => unknown> };

// Only synchronous store commands share this scope. An async handler must
// never keep it open across a yield, which could absorb a different action.
export function notebookActions(onFailure: (error: unknown) => void) {
  let active: Action | undefined;
  function wrap<A extends unknown[], R>(command: (...args: A) => R) {
    return (...args: A): R => {
      if (active) return command(...args);
      const action: Action = { edits: [], effects: new Map() };
      active = action;
      try {
        const result = command(...args);
        if (action.edits.length) {
          void commitEdits(action.edits).then(() => {
            for (const effect of action.effects.values()) {
              void Promise.resolve().then(effect).catch(error => logError('after notebook edit', error));
            }
          }, onFailure);
        }
        return result;
      } finally {
        active = undefined;
      }
    };
  }
  return {
    wrap,
    write(edit: NotebookEdit) {
      if (!active) throw Error('Missing notebook action');
      active.edits.push(edit);
    },
    after(key: string, effect: () => unknown) {
      if (!active) throw Error('Missing notebook action');
      active.effects.set(key, effect);
    },
  };
}
