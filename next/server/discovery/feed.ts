import { setTimeout as wait } from 'node:timers/promises';
import { loadHistory,loadActions,loadProfile,symbolFor,DataError,type Actions,type Profile,type History,type MarketLoadOptions } from './sources.ts';

export const controlIndices = ['sh000001','sz399001','sh000300','sh000905','sh000852','sz399006'];
export const pilotCodes = [
  '510300','510310','510330','159919','510500','159922','510510','159915',
  '159995','512010','159928','512690','512880','588000',
  '515180','515080','159905','159949','512480','510050','510880','510180',
  '158088','158081','158076','158065','159901','159845','159941','511010',
];
export type FileRow<T> = { received: string; value: T };
export type Packet = {
  id: string;
  history?: FileRow<History>;
  adjusted?: FileRow<History>;
  profile?: FileRow<Profile>;
  actions?: FileRow<Actions>;
};
export type Field = 'profile' | 'actions' | 'history' | 'adjusted';
export async function fetchField(id: string, field: Field, options:MarketLoadOptions={}) {
  const value = field==='history' || field==='adjusted' ? await loadHistory(id,options,'',field==='adjusted')
    : field==='actions' ? await loadActions(id.slice(2),options) : await loadProfile(id.slice(2),options);
  return {received:(options.now ?? new Date()).toISOString(),value};
}
// One sequential queue per host. A throttle, a forbidden response or persistent
// failures stop that queue. Callers keep the last verified snapshot and retry later.
export async function syncFields(
  ids: string[], needs: (id:string,field:Field)=>boolean,
  save: (id:string,field:Field,row:FileRow<History | Profile | Actions>)=>void,
  options: MarketLoadOptions & { load?: typeof fetchField; delayMs?: number; fail?: (id:string,field:Field,reason:string)=>void } = {},
) {
  const result = {ok:0,failed:0,paused:0};
  async function scan(fields: Field[]) {
    let errors = 0;
    let next = 0;
    for (const id of ids) for (const field of fields) {
      if (field!=='history' && controlIndices.includes(id)) continue;
      if (!needs(id,field)) continue;
      if (next>Date.now()) await wait(next-Date.now(),undefined,{signal:options.signal});
      options.signal?.throwIfAborted();
      next = Date.now()+(options.delayMs ?? 1200);
      let row;
      try {
        row = await (options.load ?? fetchField)(id,field,options);
        errors = 0;
      } catch (error) {
        options.signal?.throwIfAborted();
        const http = error instanceof DataError ? error.status : 0;
        result.failed++;
        options.fail?.(id,field,http ? 'HTTP '+http : error instanceof Error ? error.message.slice(0,64) : 'unavailable');
        if (http===429 || http===403 || ++errors>=6) { result.paused++; return; }
        continue;
      }
      save(id,field,row);
      result.ok++;
    }
  }
  await Promise.all([scan(['history','adjusted']),scan(['profile','actions'])]);
  return result;
}

export function orderedIds(codes:string[],pilot = false) {
  const listed = new Set(codes);
  const focus = pilot ? pilotCodes : pilotCodes.filter(c=>listed.has(c));
  return [...controlIndices,...new Set([...focus,...(pilot?[]:codes)].map(symbolFor))];
}
