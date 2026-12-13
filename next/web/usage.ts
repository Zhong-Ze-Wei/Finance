import type { Interaction } from '../shared/observation.ts';
import { expectedWorkspace } from './workspace-session.ts';
import { api,json } from './api.ts';

let session:string|undefined;
let events:Array<{kind:Interaction;ms?:number}>=[];
let timer:ReturnType<typeof setTimeout>|undefined;
export function configureUsage(enabled:boolean) {
  const next=enabled?expectedWorkspace()??'owner':undefined;
  if (session===next)return;
  session=next;
  clearTimeout(timer);timer=undefined;events=[];
}
export function track(kind:Interaction,ms?:number) {
  if (!session || session!==(expectedWorkspace()??'owner'))return;
  if(events.length>=20)return;
  events.push({kind,...(ms!==undefined && Number.isFinite(ms) && {ms:Math.max(0,Math.min(300000,Math.round(ms)))})});
  if(timer)return;
  timer=setTimeout(()=>{
    timer=undefined;
    const counts=events;
    events=[];
    if(session===(expectedWorkspace()??'owner')) void api('/observation/batch',json(counts)).catch(()=>{});
  },4500);
}
