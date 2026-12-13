import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ListOptions, StoreLike } from '../shared/contracts.ts';

export class Store implements StoreLike {
  db: DatabaseSync;
  constructor(filename = ':memory:') {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records(collection TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(collection,id));
      CREATE INDEX IF NOT EXISTS records_status_due ON records(collection,json_extract(value,'$.status'),json_extract(value,'$.nextAttemptAt'));
      CREATE INDEX IF NOT EXISTS records_event ON records(collection,json_extract(value,'$.eventId'));
      CREATE INDEX IF NOT EXISTS records_updated ON records(collection,updated_at);
      CREATE INDEX IF NOT EXISTS records_event_time ON records(json_extract(value,'$.occurredAt') DESC,id DESC) WHERE collection='events';
      CREATE INDEX IF NOT EXISTS records_channel_test ON records(json_extract(value,'$.channelIds[0]'),json_extract(value,'$.occurredAt') DESC,id DESC) WHERE collection='events' AND json_extract(value,'$.kind')='test';
      CREATE INDEX IF NOT EXISTS records_position_event_time ON records(json_extract(value,'$.positionId'),json_extract(value,'$.occurredAt')) WHERE collection='events';
      CREATE TABLE IF NOT EXISTS leases(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);
      PRAGMA user_version=1;`);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
  }
  get<T>(collection: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM records WHERE collection=? AND id=?').get(collection, id);
    return row ? JSON.parse(String(row.value)) as T : undefined;
  }
  list<T>(collection: string, options: ListOptions = {}): T[] {
    if(options.topicIds?.length===0)return [];
    const parameters: (string | number)[] = [collection];
    let query = 'SELECT value FROM records WHERE collection=?';
    if (options.statuses?.length) { query += ` AND json_extract(value,'$.status') IN (${options.statuses.map(() => '?').join(',')})`; parameters.push(...options.statuses); }
    if (options.eventId) { query += " AND json_extract(value,'$.eventId')=?"; parameters.push(options.eventId); }
    if (options.kind) { query += " AND json_extract(value,'$.kind')=?"; parameters.push(options.kind); }
    if (options.instrumentId) { query += " AND EXISTS (SELECT 1 FROM json_each(records.value,'$.instrumentIds') WHERE json_each.value=?)"; parameters.push(options.instrumentId); }
    if(options.topicIds?.length){query+=" AND EXISTS (SELECT 1 FROM json_each(records.value,'$.topicIds') WHERE json_each.value IN (SELECT value FROM json_each(?)))";parameters.push(JSON.stringify(options.topicIds));}
    if (options.dueBefore) { query += " AND (CASE WHEN json_extract(value,'$.status')='sending' THEN json_extract(value,'$.leaseUntil') ELSE json_extract(value,'$.nextAttemptAt') END)<=?"; parameters.push(options.dueBefore); }
    query += options.dueBefore ? " ORDER BY json_extract(value,'$.nextAttemptAt') ASC,rowid ASC" : options.newestFirst ? ' ORDER BY updated_at DESC,rowid DESC' : ' ORDER BY rowid ASC';
    if (options.limit !== undefined) { query += ' LIMIT ?'; parameters.push(Math.max(0, Math.min(50000, Math.floor(options.limit)))); }
    return this.db.prepare(query).all(...parameters).map(row => JSON.parse(String(row.value)) as T);
  }
  put<T extends { id: string }>(collection: string, item: T): T {
    this.db.prepare('INSERT INTO records(collection,id,value,updated_at) VALUES(?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(collection, item.id, JSON.stringify(item), new Date().toISOString());
    return item;
  }
  remove(collection: string, id: string) { this.db.prepare('DELETE FROM records WHERE collection=? AND id=?').run(collection, id); }
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) {
      // SQLite can roll back the whole transaction itself, for example on SQLITE_FULL.
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
  acquireLease(name: string, owner: string, ttlMs: number, now = Date.now()): boolean {
    const result = this.db.prepare('INSERT INTO leases(name,owner,expires) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<=? OR leases.owner=?').run(name, owner, now + ttlMs, now, owner);
    return result.changes > 0;
  }
  releaseLease(name: string, owner: string) { this.db.prepare('DELETE FROM leases WHERE name=? AND owner=?').run(name, owner); }
  async backup(filename: string) { await backup(this.db, filename); }
  close() { this.db.close(); }
}
