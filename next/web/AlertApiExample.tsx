import { useState } from 'react';
import { Copy, Download, KeyRound } from 'lucide-react';
import type { Channel } from '../shared/contracts.ts';
import { API_BASE, api } from './api.ts';
import { alertCurlExample, alertDeliveryCurlExample } from './alert-api-example.ts';

export default function AlertApiExample({channels,onOpenChannels}:{channels:Channel[];onOpenChannels?:()=>void}) {
  const [selectedId,setSelectedId]=useState('');
  const [feedback,setFeedback]=useState('');
  const available=channels.filter(channel=>channel.enabled);
  const selected=available.find(channel=>channel.id===selectedId);
  const origin=window.location.origin;
  const endpoint=new URL(`${API_BASE}/alerts`,origin).href;
  const sample=selected ? alertCurlExample(endpoint,selected.id) : '';
  const querySample=alertDeliveryCurlExample(origin);

  async function copy(command:string) {
    try{await navigator.clipboard.writeText(command);setFeedback('已复制命令。');}
    catch{setFeedback('可手动选中并复制命令。');}
  }
  async function downloadSchema() {
    try{
      const schema=await api('/openapi.json');
      const url=URL.createObjectURL(new Blob([JSON.stringify(schema,null,2)],{type:'application/json'}));
      const link=document.createElement('a');
      link.href=url;link.download='finance-openapi.json';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(error){setFeedback((error as Error).message);}
  }

  return <section className={onOpenChannels?'alert-integration__example':'panel settings__section'}>
    {!onOpenChannels&&<div className="panel__header"><h2>连接你的脚本</h2><KeyRound size={21}/></div>}
    <p>接口返回 202 表示已入队。用响应中的 <code>deliveriesUrl</code> 查询投递结果。</p>
    <code className="api-example">POST {endpoint}</code>
    <button className="text-button" onClick={()=>void downloadSchema()}><Download size={15}/>下载 OpenAPI 规范</button>
    {available.length ? <div className="api-channel-options" role="group" aria-label="示例通知渠道">
      {available.map(channel=><button key={channel.id} className="button" aria-pressed={selectedId===channel.id}
        onClick={()=>{setSelectedId(channel.id);setFeedback('');}}>{channel.name}{channel.config.preview?'（仅预览）':''}</button>)}
    </div> : <p className="muted">启用通知渠道后可生成提交示例。 {onOpenChannels&&<button className="text-button" onClick={onOpenChannels}>前往通知渠道</button>}</p>}
    {selected&&<>
      <p className="small muted">在脚本环境设置 FINANCE_API_TOKEN。用 FINANCE_EVENT_ID 标识一次事件，重试时保留同一编号。</p>
      <pre className="api-example api-example--command">{sample}</pre>
      <button className="button" onClick={()=>void copy(sample)}><Copy size={15}/>复制请求命令</button>
    </>}
    <p className="small muted">查询时将 <code>deliveriesUrl</code> 保存为 <code>FINANCE_DELIVERIES_PATH</code>。</p>
    <pre className="api-example api-example--command">{querySample}</pre>
    <button className="button" onClick={()=>void copy(querySample)}><Copy size={15}/>复制查询命令</button>
    <p className="small muted" role="status">{feedback}</p>
  </section>;
}
