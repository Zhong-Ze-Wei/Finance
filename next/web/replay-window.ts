export interface ReplayWindow { from: string; to: string }
export const fullReplayWindow: ReplayWindow = {from:'',to:''};

export function replayDay(point: {time: string; sessionDate?: string}) {
  return point.sessionDate || point.time.slice(0,10);
}

export function recentReplayWindow(lastDay: string, days: number): ReplayWindow {
  const end = Date.parse(lastDay + 'T00:00:00Z');
  if (!Number.isFinite(end)) return fullReplayWindow;
  return {from:new Date(end-(days-1)*86_400_000).toISOString().slice(0,10),to:lastDay};
}

/** View a slice of already evaluated signals without resetting indicator or rule state. */
export function replayWindowData<P extends {time:string;sessionDate?:string}, E>(
  points: readonly P[], events: readonly E[], eventTime: (event:E)=>string, window: ReplayWindow,
) {
  const valid = !window.from || !window.to || window.from <= window.to;
  if (!valid) return {valid,points:[],events:[]};
  if (!window.from && !window.to) return {valid,points,events};
  const includes = (day:string) => (!window.from || day >= window.from) && (!window.to || day <= window.to);
  const dayByTime = new Map(points.map(point=>[point.time,replayDay(point)]));
  return {
    valid,
    points:points.filter(point=>includes(replayDay(point))),
    events:events.filter(event=>{
      const time=eventTime(event);
      const day=dayByTime.get(time) ?? time.slice(0,10);
      return day && includes(day);
    }),
  };
}
