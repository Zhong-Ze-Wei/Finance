import { useMemo,useRef,type PointerEvent } from 'react';
import { Minus,Plus } from 'lucide-react';
import { barDate,windowIndices } from './chart-data.ts';
import type { Bar } from '../shared/contracts.ts';

type Handle = 'start'|'end'|'move';
export function TimeNavigator({bars,shown,onChange}:{bars:Bar[];shown:Bar[];onChange:(start:number,end:number)=>void}) {
  const track=useRef<HTMLDivElement>(null);
  const drag=useRef<{handle:Handle;left:number;right:number;x:number;step:number;pointer:number}|null>(null);
  const {start,end}=windowIndices(bars,shown);
  const n=bars.length-1;
  const path=useMemo(()=>{
    if(bars.length<2)return '';
    const values=bars.map(b=>Number(b.close)),min=Math.min(...values),max=Math.max(...values);
    const step=Math.max(1,Math.ceil(values.length/800)),points:string[]=[];
    for(let i=0;i<values.length;i+=step)points.push((1000*i/(values.length-1)).toFixed(1)+','+(28-24*(values[i]-min)/(max-min||1)).toFixed(1));
    points.push('1000,'+(28-24*(values.at(-1)!-min)/(max-min||1)).toFixed(1));
    return 'M'+points.join(' L');
  },[bars]);
  if(n<2 || !shown.length)return null;
  const left=start*100/n,right=(n-end)*100/n;
  function zoom(scale:number) {
    const size=Math.min(n,Math.max(2,Math.round((end-start)*scale)));
    const target=end===n?n:Math.max(size,Math.min(n,Math.round((start+end+size)/2)));
    onChange(target-size,target);
  }
  function begin(event:PointerEvent<HTMLDivElement>) {
    if(!event.isPrimary||event.button!==0)return;
    const rect=event.currentTarget.getBoundingClientRect();
    const t=(event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle|undefined;
    const pointer=(event.clientX-rect.left)*n/rect.width;
    const handle=t ?? (Math.abs(pointer-start)<Math.abs(pointer-end)?'start':'end');
    drag.current={handle,left:start,right:end,x:event.clientX,step:n/rect.width,pointer:event.pointerId};
    event.currentTarget.setPointerCapture(event.pointerId);
    if(!t) {
      if(handle==='start') drag.current.left=Math.max(0,Math.min(end-1,Math.round(pointer)));
      else drag.current.right=Math.min(n,Math.max(start+1,Math.round(pointer)));
      onChange(drag.current.left,drag.current.right);
    }
  }
  function move(event:PointerEvent<HTMLDivElement>) {
    const d=drag.current;
    if(!d || d.pointer!==event.pointerId)return;
    const delta=Math.round((event.clientX-d.x)*d.step);
    if(d.handle==='start')onChange(Math.max(0,Math.min(d.right-1,d.left+delta)),d.right);
    else if(d.handle==='end')onChange(d.left,Math.min(n,Math.max(d.left+1,d.right+delta)));
    else {
      const step=Math.max(-d.left,Math.min(n-d.right,delta));
      onChange(d.left+step,d.right+step);
    }
  }
  function handle(side:'start'|'end',i:number) {
    return <span role="slider" tabIndex={0} data-handle={side}
      aria-label={side==='start'?'视窗起点':'视窗终点'} aria-valuenow={i} aria-valuetext={barDate(bars[i])}
      aria-valuemin={side==='start'?0:start+1} aria-valuemax={side==='start'?end-1:n}
      onKeyDown={e=>{
        const delta=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0;
        if(!delta && e.key!=='Home' && e.key!=='End')return;
        e.preventDefault();e.stopPropagation();
        const next=e.key==='Home'?0:e.key==='End'?n:i+delta*(e.shiftKey?10:1);
        if(side==='start')onChange(Math.min(end-1,Math.max(0,next)),end);
        else onChange(start,Math.max(start+1,Math.min(n,next)));
      }}/>;
  }
  return <div className="time-nav" role="group" aria-label="拖动时间窗浏览不同日期">
    <button type="button" onClick={()=>zoom(1.7)} disabled={start===0 && end===n} title="缩小" aria-label="缩小图表"><Minus size={15}/></button>
    <div className="time-nav__track" ref={track} onPointerDown={begin} onPointerMove={move}
      onPointerCancel={()=>{drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}}
      onPointerUp={event=>{move(event);drag.current=null;}} onDoubleClick={()=>onChange(0,n)}>
      <svg viewBox="0 0 1000 32" preserveAspectRatio="none" aria-hidden="true"><path d={path} vectorEffect="non-scaling-stroke"/></svg>
      <span className="time-nav__span" data-handle="move" style={{left:left+'%',right:right+'%'}}>
        {handle('start',start)}{handle('end',end)}
      </span>
    </div>
    <button type="button" onClick={()=>zoom(.55)} disabled={end-start<=2} title="放大" aria-label="放大图表"><Plus size={15}/></button>
  </div>;
}
