// Only open the network after local changes settle. Keep retry state bounded
// and let Android decide when to wake a closed app.
export function scheduler(attempt: () => Promise<string>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let busy = false;
  let dirty = false;
  let failures = 0;
  function plan(delay: number) {
    clearTimeout(timer);
    if (started) timer = setTimeout(run, delay);
  }
  async function run() {
    if (!started || busy) return;
    busy = true;
    dirty = false;
    const outcome = await attempt().catch(() => 'retry');
    busy = false;
    failures = outcome === 'retry' ? Math.min(6, failures + 1) : 0;
    if (dirty) plan(3000);
    else if (outcome === 'retry') plan(15000 * 2 ** failures);
    else if (!['review', 'account', 'skipped'].includes(outcome)) plan(180000);
  }
  return {
    start() { started = true; plan(1200); },
    edit() { dirty = true; plan(3000); },
    stop() { started = false; clearTimeout(timer); },
  };
}
