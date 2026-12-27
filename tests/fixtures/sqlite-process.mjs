// A disposable SQLite process. Exiting between statements exercises SQLite's
// actual on-disk recovery without a JS finally block or graceful close.
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2]);
let stop;
process.on('message', ({ method, sql, params }) => {
  try {
    if (method === 'stopAt') {
      stop = sql;
      process.send({ ok: true });
      return;
    }
    if (sql === 'COMMIT' && stop === 'before') process.kill(process.pid, 'SIGKILL');
    const result = method === 'exec' ? db.exec(sql) : db.prepare(sql)[method](...params);
    if (sql === 'COMMIT' && stop === 'after') process.kill(process.pid, 'SIGKILL');
    process.send({ ok: true, result });
  } catch (error) {
    process.send({ ok: false, error: error.message });
  }
});
process.on('disconnect', () => db.close());
