import { useId, useState } from 'react';
import { Decimal } from 'decimal.js';
import { formatNumber } from './api.ts';
import type { CurvePoint } from './portfolio.ts';

export const shortDay=(day:string)=>day.slice(5).replace('-','/');
const D=Decimal.clone({precision:64});

export function PortfolioCurve({points,label,unit='元'}:{points:CurvePoint[];label:string;unit?:string}) {
  const id=useId();
  const [cursor,setCursor]=useState<number|null>(null);
  const last=points.length-1;
  if(last<1)return null;
  const at=Math.min(last,cursor??last);
  const item=points[at];
  const numbers=points.flatMap(p=>p.base===undefined?[p.value]:[p.base,p.value]).map(n=>new D(n));
  const max=D.max(...numbers),min=D.min(...numbers);
  const span=D.max(max.minus(min),'.01');
  const x=(i:number)=>i/last*1000;
  const y=(n:string)=>26+max.minus(n).div(span).times(168).toNumber();
  const path=points.map((p,i)=>(i?'L':'M')+x(i)+','+y(p.value)).join(' ');
  const base=points.every(p=>p.base!==undefined)
    ? points.map((p,i)=>i?'H'+x(i)+'V'+y(p.base!):'M0,'+y(p.base!)).join(' '):undefined;
  function point(el:HTMLElement,clientX:number) {
    const box=el.getBoundingClientRect();
    setCursor(Math.min(last,Math.max(0,Math.round((clientX-box.left)/box.width*last))));
  }
  const markers=last>=4?[0,Math.floor(last/2),last]:[...new Set([0,last])];
  const labelAt=(i:number)=>points[i].opening?'录入 '+shortDay(points[i].day):shortDay(points[i].day);
  return <div className="pf-curve">
    <div className="pf-cross" role="slider" aria-label={label} tabIndex={0}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={at+1}
      aria-valuetext={labelAt(at)+' '+formatNumber(item.value)+' '+unit}
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(e.key))return;
        e.preventDefault();
        setCursor(e.key==='Escape'?null:e.key==='Home'?0:e.key==='End'?last:Math.max(0,Math.min(last,at+(e.key==='ArrowLeft'?-1:1))));
      }}
      onBlur={()=>setCursor(null)}
      onPointerDown={e=>point(e.currentTarget,e.clientX)}
      onPointerMove={e=>{if(e.pointerType==='mouse'||e.buttons)point(e.currentTarget,e.clientX);}}
      onPointerLeave={e=>{if(e.pointerType==='mouse')setCursor(null);}}>
      <svg aria-hidden="true" viewBox="0 0 1000 218" preserveAspectRatio="none">
        <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity=".2"/><stop offset="1" stopColor="currentColor" stopOpacity=".015"/>
        </linearGradient></defs>
        {[26,110,194].map(h=><path key={h} d={'M0 '+h+'H1000'} fill="none" stroke="var(--border)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>)}
        <path d={path+' L1000 218 H0Z'} fill={'url(#'+id+')'}/>
        {base && <path d={base} stroke="var(--muted)" strokeDasharray="4 4" opacity=".8" strokeWidth="1.3" fill="none" vectorEffect="non-scaling-stroke"/>}
        <path d={path} stroke="currentColor" strokeWidth="2.3" fill="none" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
        {cursor!==null&&<path d={'M'+x(at)+' 0V218'} stroke="currentColor" opacity=".55" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>}
      </svg>
      <span className="pf-dot" style={{left:x(at)/10+'%',top:y(item.value)/2.18+'%'}}/>
      {cursor!==null && <output style={{left:'clamp(68px,'+x(at)/10+'%,100% - 68px)'}}>
        {labelAt(at)} <strong>{formatNumber(item.value)} {unit}</strong>
      </output>}
    </div>
    <div className="pf-y" aria-hidden="true">
      {[max,max.plus(min).div(2),min].map((v,i)=><span key={i}>{formatNumber(v.toFixed(),span.lt(10)?2:0)}</span>)}
    </div>
    <div className="pf-x" aria-hidden="true">{markers.map(i=><span key={i}>{labelAt(i)}</span>)}</div>
  </div>;
}
