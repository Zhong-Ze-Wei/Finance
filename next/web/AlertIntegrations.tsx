import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Plus } from 'lucide-react';
import type { AlertIntegration, IssuedAlertIntegration } from '../shared/accounts.ts';
import type { Channel } from '../shared/contracts.ts';
import { api, ApiError, dateTime, json } from './api.ts';
import AlertApiExample from './AlertApiExample.tsx';
import { ErrorBox, Field, Loading } from './components.tsx';

type Change = {integration:AlertIntegration;kind:'rotate'|'revoke'};

export default function AlertIntegrations({channels,onOpenChannels}:{channels:Channel[];onOpenChannels:()=>void}) {
  const [items,setItems]=useState<AlertIntegration[]|null>(null);
  const [creating,setCreating]=useState(false);
  const [name,setName]=useState('');
  const [issued,setIssued]=useState<IssuedAlertIntegration|null>(null);
  const [change,setChange]=useState<Change|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [feedback,setFeedback]=useState('');
  const [reading,setReading]=useState(0);
  const working=useRef(false);
  const createButton=useRef<HTMLButtonElement>(null);
  const copyButton=useRef<HTMLButtonElement>(null);

  useEffect(()=>{
    const request=new AbortController();
    void api<{integrations:AlertIntegration[]}>('/account/integrations',{signal:request.signal}).then(result=>{
      if(!request.signal.aborted)setItems(result.integrations);
    }).catch(error=>{if(!request.signal.aborted)setError(error.message);});
    return ()=>request.abort();
  },[reading]);
  useEffect(()=>{if(issued)copyButton.current?.focus();},[issued]);

  async function perform(work:()=>Promise<void>) {
    if(working.current)return;
    working.current=true;setBusy(true);setError(null);setFeedback('');
    try{await work();}
    catch(error){
      setError((error as Error).message);
      if(error instanceof ApiError && (error.status===409||error.status===404)){setChange(null);setReading(value=>value+1);}
    }
    finally{working.current=false;setBusy(false);}
  }
  function show(result:IssuedAlertIntegration) {
    setItems(previous=>{
      const current=previous??[];
      return current.some(item=>item.id===result.integration.id)
        ? current.map(item=>item.id===result.integration.id?result.integration:item)
        : [...current,result.integration];
    });
    setIssued(result);setChange(null);setCreating(false);setName('');
  }
  function create(event:FormEvent) {
    event.preventDefault();
    void perform(async()=>show(await api<IssuedAlertIntegration>('/account/integrations',json({name}))));
  }
  function confirm() {
    if(!change)return;
    const {integration,kind}=change;
    const path='/account/integrations/'+encodeURIComponent(integration.id);
    void perform(async()=>{
      if(kind==='rotate')show(await api<IssuedAlertIntegration>(path+'/rotate',json({version:integration.version})));
      else{
        await api(path+`?version=${integration.version}`,{method:'DELETE'});
        setItems(previous=>previous?.filter(item=>item.id!==integration.id)??[]);
        setFeedback(`${integration.name} 已撤销。`);setChange(null);
        requestAnimationFrame(()=>createButton.current?.focus());
      }
    });
  }
  function done() {setIssued(null);setFeedback('');requestAnimationFrame(()=>createButton.current?.focus());}

  return <section className="alert-integrations" aria-labelledby="alert-integrations-title">
    <div className="account-settings__heading"><h2 id="alert-integrations-title"><KeyRound size={17}/> 提醒 API</h2>
      <button className="button" ref={createButton} disabled={busy||!!issued||!items} aria-expanded={creating} onClick={()=>{setCreating(value=>!value);setChange(null);}}><Plus size={16}/>生成令牌</button></div>
    <p className="muted">供脚本提交提醒，并查询该令牌接入的投递结果。</p>
    <ErrorBox message={error}/>
    {feedback&&<p className="small" role="status">{feedback}</p>}
    {!items&&(error?<button className="button" onClick={()=>{setError(null);setReading(value=>value+1);}}>重新读取</button>:<Loading text="正在读取令牌…"/>)}
    {creating&&<form className="account-settings__invite" onSubmit={create}>
      <Field label="令牌名称"><input autoFocus value={name} onChange={event=>setName(event.target.value)} maxLength={60} required placeholder="例如 行情脚本"/></Field>
      <button className="button button--primary" disabled={busy}>生成</button>
    </form>}
    {issued&&<div className="account-settings__ticket alert-integration__secret">
      <Field label={`${issued.integration.name} 的令牌`} hint="完整令牌仅在此处显示一次。请保存到脚本环境变量。">
        <input readOnly value={issued.token} autoComplete="off" spellCheck={false} onFocus={event=>event.target.select()}/>
      </Field>
      <div className="account-settings__actions">
        <button ref={copyButton} className="button button--primary" onClick={async()=>{
          try{await navigator.clipboard.writeText(issued.token);setFeedback('已复制令牌。');}
          catch{setFeedback('可选中令牌并手动复制。');}
        }}><Copy size={15}/>复制令牌</button>
        <button className="button" onClick={done}>完成</button>
      </div>
    </div>}
    {items?.length===0&&!creating&&<p className="muted">还没有令牌。</p>}
    {!!items?.length&&<ul className="account-settings__members">{items.map(integration=><li key={integration.id}>
      <div className="account-settings__card"><div><strong>{integration.name}</strong><p>{integration.version>1?'更新于':'创建于'} {dateTime(integration.updatedAt)}</p></div>
        <div className="account-settings__actions">
          <button className="button" disabled={busy||!!issued} onClick={()=>{setChange({integration,kind:'rotate'});setCreating(false);}}>更新令牌</button>
          <button className="button" disabled={busy||!!issued} onClick={()=>{setChange({integration,kind:'revoke'});setCreating(false);}}>撤销</button>
        </div></div>
      {change?.integration.id===integration.id&&<div className="account-settings__confirm">
        <p>{change.kind==='rotate'?'更新后请替换脚本里的令牌。原令牌即刻失效，新令牌继续查询已有投递。':'撤销后，脚本无法再用此令牌提交提醒或查询回执。'}</p>
        <button className="button" disabled={busy} onClick={()=>setChange(null)}>取消</button>
        <button className="button button--primary" disabled={busy} onClick={confirm}>{change.kind==='rotate'?'确认更新':'确认撤销'}</button>
      </div>}
    </li>)}</ul>}
    <details className="evidence alert-integrations__help"><summary>请求与查询示例</summary><AlertApiExample channels={channels} onOpenChannels={onOpenChannels}/></details>
  </section>;
}
