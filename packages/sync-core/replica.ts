import { covers, crowded, fold, includes, nothing, openBaseline, type Baseline, type Folded } from './baseline';
import { MAX_HISTORY_BYTES, MAX_HISTORY_PACKETS } from './limits';
import { equalBytes, randomBytes } from '@noble/ciphers/utils.js';
import { MAX_PACKET, last, openBatch, randomId, sealBatch, sees, type Batch, type Operation, type Packet, type Random, type Vault } from './batch';
import { assemble, compare, difference, fields, recordKey, same } from './fields';
import { decodeRecord, encodeRecord, type NotebookRecord } from './notebook';
import { replay, type View } from './replay';

export type Scope = Pick<Vault, 'id' | 'epoch'>;
export interface Provider {
  readonly caughtUpOnRead?: boolean;
  // Adapters check the expected vault on EVERY request, including retries.
  // `folded` changes are in this device's baseline and need no download. A
  // device that is far behind may be offered another one's baseline first.
  read(scope: Scope, cursor: string | null, folded?: Folded):
    Promise<{ packets: Packet[]; cursor: string; more: boolean; base?: Packet }>;
  put(scope: Scope, packet: Packet): Promise<Packet>;
  // Leaves a baseline for such devices. Optional: the originals are enough.
  share?(scope: Scope, base: Packet, size: number): Promise<void>;
}
export class ExpiredCursor extends Error {}

export interface Checkpoint {
  version: 1;
  revision: number;
  scope: Scope;
  device: string;
  packets: Packet[];
  pending: string[];
  relay?: string[];
  // The packet that is a baseline, and whether Drive has yet to be offered it.
  base?: string;
  unshared?: true;
  cursor: string | null;
}
/** The changes this device knows are on Drive, besides those in its baseline. */
export function confirmed({ packets, pending, base }: Checkpoint) {
  const waiting = new Set(pending);
  return packets.filter(p => p.id !== base && !waiting.has(p.id));
}
export function foldedIn(vault: Vault, { base, packets }: Checkpoint) {
  return base ? covers(openBaseline(vault, packets.find(p => p.id === base)!)) : nothing;
}

export interface Journal {
  read(): Promise<Checkpoint | undefined>;
  // Atomically compare revision and replace. No key or decoded notebook here.
  replace(expected: number, next: Checkpoint): Promise<void>;
}
type Resolution = { field: string; versions: string[] };
export type Edit =
  | { kind: 'put'; record: NotebookRecord; resolves?: Resolution[] }
  | { kind: 'delete'; entity: NotebookRecord['entity']; id: string };

const copy = (p: Packet): Packet => ({ id: p.id, bytes: p.bytes.slice() });
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const scopeOf = ({ id, epoch }: Scope): Scope => ({ id, epoch });
const keyOf = (change: Operation) =>
  change.kind === 'put' ? recordKey(change.record) : change.entity + '/' + change.id;

function decode(vault: Vault, checkpoint: Checkpoint) {
  const { scope, packets, pending } = checkpoint;
  if (checkpoint.version !== 1 || vault.id !== scope.id || vault.epoch !== scope.epoch) {
    throw Error('Vault changed. Rebase onto a trusted copy before syncing.');
  }
  const sealed = checkpoint.base && packets.find(p => p.id === checkpoint.base);
  if (checkpoint.base && !sealed) throw Error('Missing baseline');
  const base = sealed ? openBaseline(vault, sealed) : undefined;
  const batches = new Map<string, Batch>();
  for (const packet of packets) {
    if (packet === sealed) continue;
    if (batches.has(packet.id)) throw Error('Duplicate journal packet');
    batches.set(packet.id, openBatch(vault, packet));
  }
  const relay = new Set(checkpoint.relay);
  if ([...relay].some(id => !pending.includes(id)) ||
      pending.some(id => !batches.has(id) || (!relay.has(id) && batches.get(id)?.author !== checkpoint.device)) ||
      new Set(pending).size !== pending.length) {
    throw Error('Invalid outgoing journal');
  }
  return { batches, base };
}

function prepare(view: View, edit: Edit, op: string): Operation {
  if (edit.kind === 'delete') {
    if (!view.records.some(r => recordKey(r) === edit.entity + '/' + edit.id)) throw Error('Missing delete target');
    return { ...edit, op };
  }
  const record = decodeRecord(encodeRecord(edit.record));
  const key = recordKey(record);
  if (view.deleted.includes(key)) throw Error('Restore a deleted record as a new copy');
  const before = view.records.find(r => recordKey(r) === key);
  const changed = new Set(difference(before, record));
  const resolves = edit.resolves ?? [];
  for (const resolution of resolves) {
    const current = view.conflicts.find(c => c.key === key && c.field === resolution.field);
    if (!current || !same(current.alternatives.map(a => a.op).sort(compare), [...resolution.versions].sort(compare))) {
      throw Error('Stale conflict resolution');
    }
    changed.add(resolution.field);
  }
  if (view.conflicts.some(c => c.key === key && changed.has(c.field) && !resolves.some(r => r.field === c.field))) {
    throw Error('Explicit conflict resolution required');
  }
  if (!changed.size) throw Error('No changed fields');
  return { kind: 'put', op, record, fields: [...changed].sort(compare), resolves };
}

// Only a locally prepared insert sees the exact current vector and has
// already checked parent liveness. Any overlap (including hidden history,
// orphaned children and reused operation IDs) goes through normal replay.
function projectInsert(view: View, previous: Map<string, Batch>, batch: Batch, base?: Baseline): View | undefined {
  if (view.waiting.length || batch.changes.length > 2) return;
  const keys = new Set<string>();
  const operations = new Set<string>();
  for (const change of batch.changes) {
    if (change.kind !== 'put' || change.resolves.length || operations.has(change.op)) return;
    keys.add(recordKey(change.record));
    operations.add(change.op);
  }
  for (const prior of previous.values()) {
    for (const change of prior.changes) {
      if (operations.has(change.op) || keys.has(keyOf(change))) return;
      if (change.kind === 'put' && change.record.entity === 'entry' &&
          keys.has('thread/' + change.record.data.threadId)) return;
    }
  }
  if (base && (base.deleted.some(key => keys.has(key)) || base.records.some(({ r }) =>
    keys.has(recordKey(r)) || (r.entity === 'entry' && keys.has('thread/' + r.data.threadId))))) return;
  // No previous versions, tombstones or concurrent steps can involve these
  // new IDs. Apply the same field normalization and ordering as replay.
  const records = view.records.slice();
  for (const change of batch.changes) {
    if (change.kind !== 'put') return;
    const { record } = change;
    records.push(assemble(record.entity, record.data.id, record.data.updatedAt, fields(record)));
  }
  records.sort((a, b) => compare(recordKey(a), recordKey(b)));
  const vector = new Map(view.vector).set(batch.author, last(batch));
  return { ...view, records, recovered: view.recovered.filter(r => !keys.has(r.copy.entity + '/copy-' + r.op)),
    vector: [...vector].sort(([a], [b]) => compare(a, b)) };
}

// Only encrypted packets and the checkpoint are durable. Reopen and remote
// imports rebuild the view from the authenticated history.
export class Replica {
  private state: View;
  private tail = Promise.resolve();
  private session?: Promise<void>;
  private covered?: Folded;

  private constructor(
    private vault: Vault, private journal: Journal, private checkpoint: Checkpoint,
    private batches: Map<string, Batch>, private base: Baseline | undefined, private random: Random,
  ) {
    this.state = replay([...batches.values()], base);
  }

  static async open(vault: Vault, device: string, journal: Journal, random: Random = randomBytes) {
    const saved: Checkpoint = await journal.read() ?? {
      version: 1, revision: 0, device, scope: scopeOf(vault), packets: [], pending: [], cursor: null,
    };
    if (saved.device !== device) throw Error('Device identity changed. Rebase first.');
    const owned = { ...vault, key: vault.key.slice() };
    const { batches, base } = decode(owned, saved);
    return new Replica(owned, journal, saved, batches, base, random);
  }

  view(): View { return clone(this.state); }
  get keys() { return new Set(this.state.records.map(recordKey)); }
  get recordCount() { return this.state.records.length; }
  recordsFor(keys: Set<string>) { return clone(this.state.records.filter(r => keys.has(recordKey(r)))); }
  // A capture retry should not clone every note and conflict in the notebook.
  recordsWithTitle(title: string) {
    const ids = new Set<string>();
    for (const r of this.state.records) {
      if (r.entity === 'thread' && r.data.title === title) ids.add(r.data.id);
    }
    return ids.size ? clone(this.state.records.filter(r =>
      ids.has(r.entity === 'thread' ? r.data.id : r.data.threadId))) : [];
  }
  get pending() { return this.checkpoint.pending.length; }

  writers() {
    const latest = new Map(this.base?.writers.map(([author, , time]) => [author, time]));
    for (const batch of this.batches.values()) latest.set(batch.author, Math.max(batch.time, latest.get(batch.author) ?? 0));
    return Array.from(latest, ([id, time]) => ({ suffix: id.slice(-6), current: id === this.checkpoint.device, time }));
  }

  // Retired devices may review unsent records locally. They must never reuse
  // the old writer sequence in a new epoch or automatically replay deletions.
  parentOfEntry(id: string) {
    for (const batch of this.batches.values()) for (const op of batch.changes) {
      if (op.kind === 'put' && op.record.entity === 'entry' && op.record.data.id === id) return op.record.data.threadId;
    }
    for (const { r } of this.base?.records ?? []) if (r.entity === 'entry' && r.data.id === id) return r.data.threadId;
  }

  pendingChanges(): Operation[] {
    return clone(this.checkpoint.pending.flatMap(id => this.batches.get(id)!.changes));
  }

  // Reconstruct what each deleting device saw, including conflicts that
  // were open at deletion. Concurrent appends live in view().recovered.
  deletedCopies(key: string) {
    const all = [...this.batches.values()];
    return clone(all.filter(b => !this.state.waiting.includes(b.id)).sort((a,b) => compare(a.id,b.id)).flatMap(batch => {
      const deletion = batch.changes.find(c => c.kind === 'delete' && keyOf(c) === key);
      if (!deletion) return [];
      const prior = replay(all.filter(b => sees(batch, b)), this.base);
      const records = prior.records.filter(r => recordKey(r) === key ||
        (r.entity === 'entry' && 'thread/' + r.data.threadId === key));
      const keys = new Set(records.map(recordKey));
      return [{ op: deletion.op, records, conflicts: prior.conflicts.filter(c => keys.has(c.key)) }];
    }));
  }

  private atomic(work: () => Promise<void>) {
    const next = this.tail.then(work);
    this.tail = next.catch(() => {});
    return next;
  }

  private get folded() { return this.covered ??= this.base ? covers(this.base) : nothing; }

  private async commit(next: Checkpoint, batches: Map<string, Batch>, inserted?: View, base = this.base) {
    let state = inserted ?? (batches === this.batches && base === this.base ? this.state : replay([...batches.values()], base));
    const pending = new Set(next.pending);
    if (crowded(next.packets, batches.size - pending.size)) {
      const less = fold(this.vault, batches, pending, base, state, this.random);
      if (less) {
        ({ base, batches, view: state } = less);
        next = { ...next, base: base.id, unshared: true, packets: [less.packet, ...next.packets.filter(p => less.batches.has(p.id))] };
      }
    }
    if (next.relay) {
      next.relay = next.relay.filter(id => pending.has(id));
      if (!next.relay.length) delete next.relay;
    }
    next.revision = this.checkpoint.revision + 1;
    await this.journal.replace(this.checkpoint.revision, next);
    this.checkpoint = next;
    this.batches = batches;
    this.state = state;
    if (base !== this.base) this.covered = undefined;
    this.base = base;
  }

  // Another device's baseline, if it stands for everything ours does. Changes
  // of our own that it does not know of stay on top of it. One that cannot be
  // read is passed over, because the originals say the same.
  private adopt(packet: Packet) {
    return this.atomic(async () => {
      let base: Baseline;
      const batches = new Map(this.batches);
      try {
        base = openBaseline(this.vault, packet);
        const folded = covers(base);
        if (!includes(base, this.base) || folded.size <= this.folded.size) return;
        for (const id of batches.keys()) if (folded.has(id)) batches.delete(id);
        replay([...batches.values()], base);
      } catch { return; }
      const { unshared, ...rest } = this.checkpoint;
      await this.commit({ ...rest, base: base.id, pending: rest.pending.filter(id => batches.has(id)),
        packets: [copy(packet), ...rest.packets.filter(p => batches.has(p.id))] }, batches, undefined, base);
    });
  }

  // Editors can supply the vector they opened against. A stale form must
  // be refreshed or merged before replacing a record with a full projection.
  save(changes: Edit[], time = Date.now(), expected?: View['vector']) {
    const base = expected && clone(expected);
    const input = clone(changes);
    return this.atomic(async () => {
      const { device, packets, pending } = this.checkpoint;
      const seen = this.state.vector;
      if (base && !same(base, seen)) throw Error('Stale editor view');
      if (this.state.waiting.some(id => this.batches.get(id)!.author === device)) {
        throw Error('Incomplete device history');
      }
      const prepared = input.map(edit => prepare(this.state, edit, randomId(this.random)));
      const threads = new Set(this.state.records.filter(r => r.entity === 'thread').map(recordKey));
      for (const change of prepared) {
        if (change.kind === 'delete') threads.delete(keyOf(change));
        else if (change.record.entity === 'thread') threads.add(keyOf(change));
      }
      for (const change of prepared) {
        if (change.kind === 'put' && change.record.entity === 'entry' && !threads.has('thread/' + change.record.data.threadId)) {
          throw Error('Missing destination thread');
        }
      }
      const id = randomId(this.random);
      if (this.batches.has(id)) throw Error('Repeated transaction identity');
      const packet = sealBatch(this.vault, {
        version: 1, id, author: device, first: (new Map(seen).get(device) ?? 0) + 1,
        seen, changes: prepared, time,
      }, this.random);
      const batch = openBatch(this.vault, packet);
      const batches = new Map(this.batches).set(id, batch);
      await this.commit({ ...this.checkpoint, packets: [...packets, packet], pending: [...pending, id] },
        batches, projectInsert(this.state, this.batches, batch, this.base));
    });
  }

  // Restoring a recovered or retired projection always creates a fresh ID.
  // A restored entry needs an explicit, live parent. No alerts are scheduled.
  async restoreAsCopy(record: NotebookRecord, destination?: string): Promise<string> {
    const id = randomId(this.random);
    const now = Date.now();
    const fresh = { id, createdAt: now, updatedAt: now };
    if (record.entity === 'entry') {
      if (!destination) throw Error('Choose a destination for this copy');
      await this.save([{ kind: 'put', record: {
        ...record, data: { ...record.data, ...fresh, threadId: destination },
      } }], now);
    } else {
      await this.save([{ kind: 'put', record: { ...record, data: { ...record.data, ...fresh } } }], now);
    }
    return id;
  }

  // Explicit exchange only. A phone file contains Drive-confirmed history.
  // A browser file contains unconfirmed edits the phone must relay to Drive.
  async importTransfer(packets: Packet[], from: 'phone' | 'browser', base?: string) {
    const sealed = packets.find(p => p.id === base);
    if (base && (!sealed || from === 'browser')) throw Error('Missing baseline');
    const input = packets.filter(p => p !== sealed).map(copy);
    if (sealed) await this.adopt(sealed);
    return this.atomic(async () => {
      const batches = new Map(this.batches);
      const stored = new Map(this.checkpoint.packets.map(p => [p.id, p]));
      const pending = new Set(this.checkpoint.pending);
      const relay = new Set(this.checkpoint.relay);
      let changed = false;
      for (const packet of input) {
        if (this.folded.has(packet.id)) continue;
        const prior = stored.get(packet.id);
        if (prior && !equalBytes(prior.bytes, packet.bytes)) throw Error('Conflicting packet identity');
        if (!prior) {
          const batch = openBatch(this.vault, packet);
          if (batch.author === this.checkpoint.device) throw Error('Unexpected device history');
          batches.set(packet.id, batch);
          stored.set(packet.id, packet);
          changed = true;
          if (from === 'browser') {
            pending.add(packet.id);
            relay.add(packet.id);
          }
        }
        if (from === 'phone' && pending.delete(packet.id)) changed = true;
      }
      if (!changed) return;
      if (replay([...batches.values()], this.base).waiting.length) throw Error('Missing or excessive history');
      await this.commit({ ...this.checkpoint, packets: [...stored.values()], pending: [...pending],
        relay: [...relay], cursor: null }, batches);
    });
  }

  private async pull(provider: Provider) {
    let cursor = this.checkpoint.cursor;
    let rescanned = false;
    for (let i = 0; i < 1024; i++) {
      let page;
      try {
        page = await provider.read(scopeOf(this.vault), cursor, this.folded);
      } catch (error) {
        if (!(error instanceof ExpiredCursor) || rescanned || cursor === null) throw error;
        cursor = null;
        rescanned = true;
        continue;
      }
      if (page.more && page.cursor === cursor) throw Error('Sync cursor stalled');
      if (page.packets.length > MAX_HISTORY_PACKETS) throw Error('Too many packets in sync page');
      if (typeof page.cursor !== 'string' || page.cursor.length > 4096) throw Error('Invalid sync cursor');
      if (page.packets.some(p => p.bytes.length > MAX_PACKET || p.bytes.length < 40)) {
        throw Error('Invalid sync packet size');
      }
      if (page.base) await this.adopt(page.base);
      const received = page.packets.map(copy);
      await this.atomic(async () => {
        if (!received.length && this.checkpoint.cursor === page.cursor) return;
        const batches = new Map(this.batches);
        const packets = new Map(this.checkpoint.packets.map(p => [p.id, p]));
        const pending = new Set(this.checkpoint.pending);
        for (const packet of received) {
          if (this.folded.has(packet.id)) continue;
          const prior = packets.get(packet.id);
          if (prior) {
            if (!equalBytes(prior.bytes, packet.bytes)) throw Error('Conflicting sync packet ID');
          } else {
            batches.set(packet.id, openBatch(this.vault, packet));
            packets.set(packet.id, packet);
          }
          pending.delete(packet.id);
        }
        const added = batches.size !== this.batches.size;
        if (!added && pending.size === this.pending && this.checkpoint.cursor === page.cursor) return;
        await this.commit({ ...this.checkpoint, cursor: page.cursor, packets: [...packets.values()], pending: [...pending] },
          added ? batches : this.batches);
      });
      cursor = page.cursor;
      if (!page.more) return;
    }
    throw Error('Sync page limit exceeded');
  }

  private async upload(provider: Provider) {
    for (const id of this.checkpoint.pending) {
      const packet = this.checkpoint.packets.find(p => p.id === id)!;
      const receipt = await provider.put(scopeOf(this.vault), copy(packet));
      if (receipt.id !== id || !equalBytes(packet.bytes, receipt.bytes)) throw Error('Unconfirmed upload');
      await this.atomic(async () => {
        const pending = this.checkpoint.pending.filter(p => p !== id);
        await this.commit({ ...this.checkpoint, pending }, this.batches);
      });
    }
  }

  private async exchange(provider: Provider) {
    // After a long time offline, our own changes can leave no room for anyone
    // else's. Once they are on Drive they can be folded.
    const { packets } = this.checkpoint;
    if (this.pending && (packets.length > MAX_HISTORY_PACKETS * .75 ||
        packets.reduce((n, p) => n + p.bytes.length, 0) > MAX_HISTORY_BYTES * .75)) await this.upload(provider);
    await this.pull(provider);
    if (!provider.caughtUpOnRead || this.pending) {
      await this.upload(provider);
      await this.pull(provider);
    }
    const { base, unshared } = this.checkpoint;
    if (!unshared || !provider.share) return;
    // A courtesy to devices that are far behind. This sync is already complete.
    try { await provider.share(scopeOf(this.vault), copy(this.checkpoint.packets.find(p => p.id === base)!), this.folded.size); }
    catch { return; }
    await this.atomic(async () => {
      if (this.checkpoint.base !== base) return;
      const { unshared: _, ...rest } = this.checkpoint;
      await this.commit(rest, this.batches);
    });
  }

  private once(work: () => Promise<void>) {
    // Network waits never hold the local save queue.
    if (!this.session) this.session = work().finally(() => { this.session = undefined; });
    return this.session;
  }
  sync(provider: Provider) { return this.once(() => this.exchange(provider)); }
  /** Only one way, for a first look or to make room. */
  receive(provider: Provider) { return this.once(() => this.pull(provider)); }
  send(provider: Provider) { return this.once(() => this.upload(provider)); }
}
