import { ChannelAccess } from './channel-access.ts';
import { ChannelForm } from './ChannelForm.tsx';
import { channelNames } from '../shared/channels.ts';
import { useContext, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import type { Channel } from '../shared/contracts.ts';
import { estimateBasis, ladder, levelHit, reference, trialBasis, validLevel, type Benchmark, type IndexPlan, type IndexTape, type LevelInput } from '../shared/index-plans.ts';
import { api, formatNumber, json, signed } from './api.ts';
import { Modal } from './Modal.tsx';

type Props={
  index:Benchmark;
  tape:IndexTape;
  basis:ReturnType<typeof estimateBasis>;
  previous?:IndexPlan;
  unavailable:boolean;
  refresh:()=>void;
  otherBudget:number;
  channels:Channel[];
  close:()=>void;
  done:(message:string)=>void;
};
export const distance=(price:string,target:string)=>signed((Number(target)/Number(price)-1)*100)+'%';
export function IndexPlanEditor({index,tape,basis,previous,unavailable,refresh,otherBudget,channels,close,done}:Props) {
  const [source,selectSource]=useState<IndexPlan['basis']>(previous?.basis??(tape.rows.length?'close':'market'));
  const [anchor,setAnchor]=useState(()=>reference(tape,source)?.price??tape.rows[0]?.close??tape.live?.price??'');
  const [version,acceptVersion]=useState(previous?.version??0);
  const changed=version!==(previous?.version??0);
  const [step,setStep]=useState('4');
  const [count,setCount]=useState(3);
  const [budget,setBudget]=useState('');
  const [up,setUp]=useState(false);
  const [rows,setRows]=useState<LevelInput[]>(()=>previous?.levels.map(({point,direction,amount})=>({point,direction,amount}))??ladder(anchor,4,3,''));
  const [dirty,mark]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,warn]=useState('');
  const destinations=channels.filter(c=>c.enabled);
  const [adding, setAdding] = useState(false);
  const { added } = useContext(ChannelAccess);
  const [target,choose]=useState(()=>previous?.channelId?{id:previous.channelId,version:previous.channelVersion}:undefined);
  const channel=destinations.find(c=>c.id===target?.id && c.version===target.version);
  const preview = channel?.kind==='email' && channel.config.preview!==false;
  const outdated=!!target&&!channel;
  const current=unavailable?undefined:reference(tape,source);
  const price=current?.price;
  const candidates=/^\d{1,2}(\.\d{1,2})?$/.test(step)?ladder(anchor,Number(step),count,budget,up?'up':'down'):[];
  const hit=(r:LevelInput)=>price&&validLevel(r)&&levelHit(price,r);
  const blocked=!!rows.some(hit);
  const consistent=!!rows.length&&rows.every(validLevel)&&new Set(rows.map(r=>Number(r.point))).size===rows.length;
  const complete=!!current && !dirty && consistent && !blocked && !changed && !outdated;
  const projected=consistent?trialBasis(basis,rows):undefined;
  const total=consistent?rows.reduce((sum,r)=>sum+Number(r.amount??0),0):0;
  const down=consistent?rows.filter(r=>r.direction==='down').reduce((sum,r)=>sum+Number(r.amount??0),0):0;
  function manual(next:LevelInput[]) {mark(false);warn('');setRows(next);}
  function change(i:number,patch:Partial<LevelInput>) {
    manual(rows.map((r,j)=>i===j?{...r,...patch}:r));
  }
  async function save() {
    if(!complete||busy)return;
    setBusy(true);warn('');
    try {
      await api('/index-plans/'+index.code,json({version,basis:source,levels:rows,
        ...(channel && {channelId:channel.id,channelVersion:channel.version})},'PUT'));
      done('已启用 '+index.name+' 的 '+rows.length+' 档提醒。');
    } catch(e){warn((e as Error).message);refresh();}
    finally {setBusy(false);}
  }
  function modified() {mark(true);warn('');}
  return <><Modal suspended={adding} title={index.name+' · 阶梯试算'} className="pf-dialog pf-plan-editor" onClose={()=>{if(!busy)close();}}>
    <form onSubmit={e=>e.preventDefault()}>
      <div className="pf-quote-setting">
        <b>{price?formatNumber(price)+' 点':'待更新'}</b>
        <div className="pf-toggles" role="group" aria-label="提醒口径">
          <button type="button" aria-pressed={source==='close'} onClick={()=>selectSource('close')}>收盘确认</button>
          {index.realtime && <button type="button" aria-pressed={source==='market'} onClick={()=>selectSource('market')}>盘中采样</button>}
        </div>
      </div>
      <p>{current && (current.asOf.length===10?current.asOf+' 收盘 · ':new Date(current.asOf).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})+' · ')}
        {source==='close'?'只看公布的收盘点位，盘中触及不提醒。':'约每半分钟采样，可能错过短暂波动。午间暂停，收盘后核对收盘点位。'}</p>
      <section className="pf-builder">
        <div className="pf-fields">
          <label>基准点位<input inputMode="decimal" value={anchor} maxLength={15} onChange={e=>{setAnchor(e.target.value);modified();}}/></label>
          <label>总预算（元，可选）<input inputMode="decimal" placeholder="均分到各档" value={budget} maxLength={15} onChange={e=>{setBudget(e.target.value);modified();}}/></label>
        </div>
        <div className="pf-anchor-tools">
          {price && <button type="button" onClick={()=>{setAnchor(price);modified();}}>用当前点位</button>}
          {basis && <button type="button" onClick={()=>{setAnchor(basis.point);modified();}}>用回本参考 {formatNumber(basis.point)}</button>}
        </div>
        <div className="pf-fields pf-fields-3">
          <label>方向<select value={up?'up':'down'} onChange={e=>{setUp(e.target.value==='up');modified();}}>
            <option value="down">下跌</option><option value="up">上涨</option></select></label>
          <label>间距（%）<input inputMode="decimal" value={step} maxLength={5} onChange={e=>{setStep(e.target.value);modified();}}/></label>
          <label>档数<select value={count} onChange={e=>{setCount(+e.target.value);modified();}}>
            {[1,2,3,4,5,6,7,8].map(n=><option key={n} value={n}>{n} 档</option>)}</select></label>
        </div>
        <button type="button" disabled={!candidates.length} className="pf-generate" onClick={()=>manual(candidates)}>
          {dirty?'更新下方档位':'重新生成档位'}</button>
        {dirty && <button type="button" onClick={()=>manual(rows)}>保留下方手填档位</button>}
        {!candidates.length&&<p role="alert">请核对基准、预算及间距，总幅度需小于 100%。</p>}
      </section>
      <div className="pf-level-inputs">
        <div><span>触发</span><span>指数点位</span><span>计划金额（元）</span></div>
        {rows.map((r,i)=><div key={i}>
          <button type="button" aria-label={'第'+(i+1)+'档，'+(r.direction==='down'?'跌至':'涨至')+'，切换方向'}
            onClick={()=>change(i,{direction:r.direction==='down'?'up':'down'})}>
            {r.direction==='down'?<><ArrowDown size={14}/>跌至</>:<><ArrowUp size={14}/>涨至</>}</button>
          <input inputMode="decimal" aria-label={'第'+(i+1)+'档点位'} value={r.point} maxLength={11} onChange={e=>change(i,{point:e.target.value})}/>
          <input inputMode="decimal" aria-label={'第'+(i+1)+'档计划金额'} value={r.amount??''} maxLength={15} placeholder="可不填" onChange={e=>change(i,{amount:e.target.value})}/>
          <button type="button" aria-label={'移除第'+(i+1)+'档'} disabled={rows.length===1} onClick={()=>manual(rows.filter((_,j)=>j!==i))}><X size={16}/></button>
          {price && validLevel(r) && <small className={hit(r)?'pf-error':''}>{hit(r)?'已达到，请调整方向或点位':'距当前 '+distance(price,r.point)}</small>}
        </div>)}
        {rows.length<8 && <button type="button" onClick={()=>manual([...rows,{direction:up?'up':'down',point:''}])}><Plus size={15}/>加一档</button>}
      </div>
      {total>0 && <div className="pf-projection">已填计划金额共 <b>{formatNumber(total)}</b> 元
        {down>0 && otherBudget>0 && <p>加上其他指数监测中的下跌档，已填预算合计 {formatNumber(down+otherBudget)} 元。多条指数可能同日触发。</p>}
        {projected && basis && <p>若每档都按该点位买入，回本参考约从 {formatNumber(basis.point)} 变为 <b>{formatNumber(projected)}</b> 点。假设完全跟踪，不含新增费用。</p>}</div>}
      <label>通知方式<select value={outdated?'changed':channel?.id??''} onChange={e=>{
        const next=destinations.find(c=>c.id===e.target.value);
        choose(next?{id:next.id,version:next.version}:undefined);warn('');
      }}>
        {outdated && <option value="changed" disabled>渠道已变化，请重新选择</option>}
        <option value="">仅站内提醒</option>
        {destinations.map(c=><option value={c.id} key={c.id}>{c.kind==='email' && c.config.preview!==false?'仅预览':channelNames[c.kind]}{c.name!==channelNames[c.kind]?' · '+c.name:''}</option>)}
      </select></label>
      {channel && <p>{preview?'仅作预览，不会外发。':channel.kind==='email'?'收件人 '+String(channel.config.to):'到点后通过 '+channel.name+' 通知，触发记录保留在站内。'}</p>}
      <button type="button" className="text-button nc-add" onClick={()=>setAdding(true)}><Plus size={15}/>添加通知渠道</button>
      <p>{previous?'启用后替换该指数原计划。':''}每档只提醒一次，跨档合并。指数提醒在整个工作区生效，不会下单。</p>
      {changed && <div role="alert" className="pf-error">
        原计划已{!previous?'删除':previous.enabled?'更新':'暂停'}。{previous && '最新档位 '+previous.levels.map(l=>l.point+(l.hit?'（已到）':'')).join('、')+'。'}
        <button type="button" onClick={()=>{acceptVersion(previous?.version??0);warn('');}}>已核对，保留本次输入</button></div>}
      {(!consistent || dirty || blocked || !price || error) && <p role="alert" className="pf-error">
        {error || (!price?'行情待更新，暂不能启用。':dirty?'请生成新档位，或直接修改下方档位。':blocked?'已达到的档位需修改后再启用。':'请核对金额和点位，同一点位只能保留一档。')}
        {!price && <button type="button" onClick={refresh}>刷新行情</button>}
      </p>}
      <div className="pf-actions"><button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="button button--primary" onClick={()=>void save()} disabled={!complete||busy}>
          {busy?'正在保存…':preview?'启用预览提醒':channel?'启用到点通知':'启用站内提醒'}</button></div>
    </form>
  </Modal>
    {adding && <ChannelForm backLabel="返回点位计划" onClose={()=>setAdding(false)} onSaved={next=>{
      added(next);
      if (next.enabled) choose({id:next.id,version:next.version});
    }}/>}
  </>;
}
