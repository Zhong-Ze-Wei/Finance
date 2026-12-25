import { useEffect, useState } from 'react';
import { ChartNoAxesCombined, Check, SlidersHorizontal, TableProperties } from 'lucide-react';
import { workspacePreference } from './workspace-session.ts';

const views=[
  {id:'overview',label:'总览',icon:ChartNoAxesCombined,detail:'先看总市值、净投入和投资损益，再看哪只基金影响最大。'},
  {id:'levels',label:'点位',icon:SlidersHorizontal,detail:'对照指数、估算回本点和下一档提醒，试算分批投入。'},
  {id:'table',label:'明细',icon:TableProperties,detail:'逐行比较全部持仓，可按市值、持有盈亏或涨跌幅排序。'},
] as const;
export type PortfolioLayout=typeof views[number]['id'];
type Preference={layout:PortfolioLayout;redUp:boolean};
const eventName='finance:portfolio-display';
function read(key:string):Preference {
  let value:Partial<Preference>={};
  try {value=JSON.parse(localStorage.getItem(key)??'{}')??{};}catch {/* private browsing */}
  const linked=new URLSearchParams(window.location.search).get('layout');
  const layout=views.find(v=>v.id===linked)??views.find(v=>v.id===value.layout);
  return {layout:layout?.id??'overview',redUp:value.redUp!==false};
}

export function usePortfolioDisplay(viewer?:string) {
  const key=workspacePreference('finance-display',viewer??'owner');
  const [pref,set]=useState(()=>read(key));
  useEffect(()=>{
    const listener=(event:Event)=>{
      const detail=(event as CustomEvent<{key:string;value:Preference}>).detail;
      if(detail.key===key)set(detail.value);
    };
    window.addEventListener(eventName,listener);
    return ()=>window.removeEventListener(eventName,listener);
  },[key]);
  function change(patch:Partial<Preference>) {
    const value={...pref,...patch};
    set(value);
    try {
      localStorage.setItem(key,JSON.stringify(value));
    } catch { /* The tab remains usable without storage. */ }
    const url=new URL(window.location.href);
    if(url.searchParams.has('layout')) {
      url.searchParams.delete('layout');
      window.history.replaceState(window.history.state,'',url);
    }
    window.dispatchEvent(new CustomEvent(eventName,{detail:{key,value}}));
  }
  return {...pref,change};
}

export function LayoutChooser({layout,choose,notify=false}:{layout:PortfolioLayout;choose:(layout:PortfolioLayout)=>void;notify?:boolean}) {
  return <div className="pf-switch" role="group" aria-label="持仓视图">{views.map(({id,label,icon:Icon})=>
    <button type="button" key={id} aria-pressed={layout===id} onClick={()=>choose(id)}>
      <Icon size={16} aria-hidden="true"/>{label}{id==='levels' && notify && <i title="已有到点提醒"/>}
    </button>)}</div>;
}

export function DisplaySettings({viewer}:{viewer?:string}) {
  const {layout,redUp,change}=usePortfolioDisplay(viewer);
  return <section className="settings__section pf-prefs">
    <h2>持仓首页</h2><p>当前设备单独记住你的选择。也可直接在持仓页切换。</p>
    <div role="group" aria-label="持仓默认视图">{views.map(({id,label,detail})=>
      <button key={id} type="button" data-layout={id} aria-pressed={layout===id} onClick={()=>change({layout:id})}>
        <svg viewBox="0 0 108 62" aria-hidden="true">
          <rect width="108" height="62" fill="var(--field)" rx="6"/>
          {id==='overview'?<>
            <path d="M7 11H47M7 17H33" stroke="currentColor" strokeWidth="4"/>
            <path d="M6 40L18 33L29 36L45 23L50 27L60 18" fill="none" stroke="currentColor" strokeWidth="2.5"/>
            {[12,23,34,45].map(y=><path key={y} d={'M70 '+y+'h29'} stroke="currentColor" strokeWidth="5" opacity=".4"/>)}
          </>:id==='levels'?<>
            {[13,25,37,49].map(y=><path key={y} d={'M8 '+y+'h24'} stroke="currentColor" strokeWidth="6" opacity={y===25?1:.32}/>)}
            <path d="M40 32H102" stroke="currentColor" strokeWidth="2"/>
            {[48,62,76,90].map(x=><circle key={x} cx={x} cy={32} r={x===76?5:3} fill="currentColor"/>)}
          </>:<>
            {[11,21,31,41,51].map(y=><path key={y} d={'M8 '+y+'h32m10 0h12m7 0h12m7 0h12'} stroke="currentColor" opacity={y===11?1:.45} strokeWidth="5"/>)}
          </>}
        </svg>
        <span><b>{label}</b><small>{detail}</small></span>{layout===id&&<Check size={19}/>}
      </button>)}</div>
    <h3>持仓涨跌颜色</h3>
    <div className="pf-color-picker" role="group" aria-label="涨跌颜色">{[true,false].map(red=>
      <button type="button" key={String(red)} aria-pressed={redUp===red} onClick={()=>change({redUp:red})}>
        {red?'红涨绿跌':'绿涨红跌'}
      </button>)}</div>
  </section>;
}
