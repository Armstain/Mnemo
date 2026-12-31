// The unlocked sync tab owns the only writer. A popup can request a save
// and see destination titles. Neither keys nor Google grants cross the port.
import { PilotError } from '../../packages/sync-core/drive-provider';

const runtime = (globalThis.browser ?? globalThis.chrome)?.runtime;
const name = 'mnemo-quick-v1';
export const supported = !!(runtime?.connect && runtime.onConnect && navigator.locks);

export function hostQuick({ current, touch, list, save, lock, browse }) {
  return new Promise((resolve, reject) => {
    navigator.locks.request(name, { ifAvailable: true }, lease => {
      if (!lease) throw new PilotError('Turn off Quick capture in the other sync tab first.');
      return new Promise(release => {
        const ports = new Set();
        // Held in this unlocked tab's memory only. It ends with Quick capture.
        let draft;
        function accept(port) {
          if (port.name !== name || port.sender?.id !== runtime.id ||
              port.sender.url !== runtime.getURL('index.html')) return;
          if (!current()) return;
          ports.add(port);
          port.onDisconnect.addListener(() => ports.delete(port));
          const send = value => {
            if (ports.has(port)) {
              try { port.postMessage(value); } catch { ports.delete(port); }
            }
          };
          let saving = false;
          port.onMessage.addListener(async message => {
            if (!ports.has(port) || !current()) return;
            if (message.type === 'lock') return lock();
            touch();
            if (message.type === 'library') return browse();
            if (message.type === 'draft') { draft = message.input; return; }
            if (message.type !== 'save' || saving) return;
            saving = true;
            try {
              const result = await save(message.input);
              if (!result.duplicate) draft = undefined;
              send({ type: 'saved', ...result, ...list() });
            } catch (error) {
              send({ type: 'error', message: error instanceof PilotError ? error.message :
                'Couldn’t confirm this save. Check the sync tab before retrying.' });
            } finally { saving = false; }
          });
          send({ type: 'ready', ...list(), draft });
        }
        runtime.onConnect.addListener(accept);
        resolve(() => {
          runtime.onConnect.removeListener(accept);
          for (const port of ports) port.disconnect();
          ports.clear();
          release();
        });
      });
    }).catch(reject);
  });
}

export async function joinQuick(onLock) {
  if (!supported) return;
  const port = runtime.connect({ name });
  return new Promise(resolve => {
    let joined = false;
    let pending;
    // A background tab may need more than one scheduler tick to wake up.
    // With no host, onDisconnect still returns to normal unlock immediately.
    const timeout = setTimeout(() => { port.disconnect(); resolve(); }, 3000);
    port.onDisconnect.addListener(() => {
      // No listener is the usual case when the sync tab is closed.
      void runtime.lastError;
      clearTimeout(timeout);
      if (!joined) return resolve();
      pending?.reject(new Error('Locked'));
      onLock();
    });
    port.onMessage.addListener(message => {
      if (message.type === 'ready' && !joined) {
        clearTimeout(timeout);
        joined = true;
        resolve({
          initial: message,
          browse: () => port.postMessage({ type: 'library' }),
          touch: () => port.postMessage({ type: 'touch' }),
          lock: () => port.postMessage({ type: 'lock' }),
          draft: input => port.postMessage({ type: 'draft', input }),
          close: () => port.disconnect(),
          save: input => new Promise((resolve, reject) => {
            pending = { resolve, reject };
            port.postMessage({ type: 'save', input });
          }),
        });
      } else if (message.type === 'saved') pending?.resolve(message);
      else if (message.type === 'error') pending?.reject(new PilotError(message.message));
    });
  });
}
