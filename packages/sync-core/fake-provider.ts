import { equalBytes } from '@noble/ciphers/utils.js';
import type { Packet } from './batch';
import type { Folded } from './baseline';
import { ExpiredCursor, type Checkpoint, type Journal, type Provider, type Scope } from './replica';

function copy(p: Packet): Packet {
  return { id: p.id, bytes: p.bytes.slice() };
}

function snapshot(state: Checkpoint): Checkpoint {
  return { ...state, scope: { ...state.scope }, pending: [...state.pending], packets: state.packets.map(copy) };
}

// Test adapters. No account, network, key storage or app database access.
export class MemoryJournal implements Journal {
  private state?: Checkpoint;
  failNext = false;

  async read() { return this.state && snapshot(this.state); }
  async replace(expected: number, next: Checkpoint) {
    if (this.failNext) {
      this.failNext = false;
      throw Error('Storage full');
    }
    if ((this.state?.revision ?? 0) !== expected) throw Error('Stale journal writer');
    this.state = snapshot(next);
  }
}

export class FakeProvider implements Provider {
  private log: Packet[] = [];
  private generation = 1;
  offline = false;
  loseReceipt = false;
  attempts: Packet[] = [];
  bases: { packet: Packet; size: number }[] = [];

  private scope: Scope;
  constructor({ id, epoch }: Scope, private pageSize = 8) {
    this.scope = { id, epoch };
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 128) throw Error('Invalid page size');
  }

  packets() { return this.log.map(copy); }
  deliver(...packets: Packet[]) { this.log.push(...packets.map(copy)); }
  expireCursor() { this.generation++; }

  private check(scope: Scope) {
    if (this.offline) throw Error('Offline');
    if (scope.id !== this.scope.id || scope.epoch !== this.scope.epoch) throw Error('Vault changed. Rebase first.');
  }

  async put(scope: Scope, packet: Packet) {
    this.check(scope);
    this.attempts.push(copy(packet));
    const prior = this.log.find(p => p.id === packet.id);
    if (prior && !equalBytes(prior.bytes, packet.bytes)) throw Error('Conflicting sync packet ID');
    if (!prior) this.deliver(packet);
    if (this.loseReceipt) {
      this.loseReceipt = false;
      throw Error('Upload timed out');
    }
    return copy(packet);
  }

  async share(scope: Scope, packet: Packet, size: number) {
    this.check(scope);
    this.bases.push({ packet: copy(packet), size });
  }

  async read(scope: Scope, cursor: string | null, folded?: Folded) {
    this.check(scope);
    const best = this.bases.at(-1);
    if (cursor === null && best && best.size > (folded?.size ?? 0)) {
      return { packets: [], base: copy(best.packet), cursor: this.generation + '/0', more: true };
    }
    const [generation, start] = cursor === null ? [this.generation, 0] : cursor.split('/').map(Number);
    if (generation !== this.generation || !Number.isSafeInteger(start) || start < 0 || start > this.log.length) {
      throw new ExpiredCursor();
    }
    const packets = this.log.slice(start, start + this.pageSize).map(copy);
    const offset = start + packets.length;
    return { packets, cursor: this.generation + '/' + offset, more: offset < this.log.length };
  }
}
