import { createHash } from 'node:crypto';
import type { Board, Channel, Instrument, Position, Rule } from '../shared/contracts.ts';

type ExportedState = { board: Board; positions: Position[]; instruments: Instrument[]; rules: Rule[]; channels: Channel[] };
type FingerprintSet = Record<'board' | 'positions' | 'instruments' | 'rules' | 'channels', string>;

export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

export function liveFingerprints(data: ExportedState): FingerprintSet {
  const byId = <T extends { id: string }>(items: T[]) => [...items].sort((left, right) => left.id.localeCompare(right.id));
  const fingerprint = (value: unknown) => sha256(JSON.stringify(value));
  return {
    positions: fingerprint(byId(data.positions)),
    instruments: fingerprint(byId(data.instruments)),
    board: fingerprint(data.board),
    rules: fingerprint(byId(data.rules)),
    channels: fingerprint(byId(data.channels.map(({ deliveryIssues, ...channel }) => channel))),
  };
}

export function changedLiveFingerprints(current: FingerprintSet, baseline: unknown) {
  if (!baseline || typeof baseline !== 'object') throw new Error('Missing production fingerprints');
  const expected = (baseline as { fingerprints?: Partial<FingerprintSet> }).fingerprints;
  const keys = Object.keys(current) as (keyof FingerprintSet)[];
  if (!expected || keys.some(key => !/^[a-f0-9]{64}$/.test(expected[key] ?? ''))) throw new Error('Invalid production fingerprints');
  return keys.filter(key => current[key] !== expected[key]);
}
