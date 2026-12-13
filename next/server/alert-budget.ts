import type { Store } from './store.ts';
/** Count committed rule events, not provider attempts. The engine calls this
 * inside its event transaction, so simultaneous rules share one asset budget.
 * Scanning a bounded indexed window also survives restarts, re-arming and a
 * timezone edit without resetting a separate counter. */
export function dailyRuleEvents(store: Store, positionId: string, now: Date, timezone: string): number {
 const format = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});
 const today=format.format(now);
 const rows=store.db.prepare("SELECT json_extract(value,'$.occurredAt') AS at FROM records WHERE collection='events' AND json_extract(value,'$.positionId')=? AND json_extract(value,'$.occurredAt')>=? AND json_extract(value,'$.occurredAt')<=? AND json_extract(value,'$.kind')='rule'").all(positionId,new Date(now.getTime()-48*3600000).toISOString(),now.toISOString());
 return rows.filter(row=>format.format(new Date(String(row.at)))===today).length;
}
