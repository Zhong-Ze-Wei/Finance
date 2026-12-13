import { useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { NewsTopic } from '../shared/news-topics.ts';
import { api, ApiError, json } from './api.ts';
import { ErrorBox, Field } from './components.tsx';

export default function NewsTopics({topics,selected,onSelect,onAdd,onRemove,onReload}:{
  topics:NewsTopic[];selected:string;onSelect:(id:string)=>void;onAdd:(topic:NewsTopic)=>void;onRemove:(id:string)=>void;onReload:()=>void;
}) {
  const [editing,setEditing]=useState(false);
  const [name,setName]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [feedback,setFeedback]=useState('');
  const pending=useRef(false);
  const addButton=useRef<HTMLButtonElement>(null);

  async function perform(action:()=>Promise<void>) {
    if(pending.current)return;
    pending.current=true;setBusy(true);setError(null);setFeedback('');
    let done=false;
    try{await action();done=true;}
    catch(error){
      setError((error as Error).message);
      if(error instanceof ApiError && (error.status===404||error.code==='VERSION_CONFLICT'))onReload();
    }finally{
      pending.current=false;setBusy(false);
      if(done)requestAnimationFrame(()=>addButton.current?.focus());
    }
  }

  function add(event:FormEvent) {
    event.preventDefault();
    void perform(async()=>{
      const topic=await api<NewsTopic>('/news/topics',json({name}));
      onAdd(topic);setName('');setEditing(false);setFeedback(`已关注 ${topic.name}。`);
    });
  }

  function remove(topic:NewsTopic) {
    void perform(async()=>{
      await api(`/news/topics/${encodeURIComponent(topic.id)}?version=${encodeURIComponent(topic.version)}`,{method:'DELETE'});
      onRemove(topic.id);setFeedback(`已取消关注 ${topic.name}。`);
    });
  }

  return <section className="news-topics" aria-label="管理关注主题">
    <div className="news-topics__bar">
      {!!topics.length&&<ul className="news-topics__choices" aria-label="选择关注主题">
        {topics.length>1&&<li><button type="button" className="button" aria-pressed={selected==='all'} onClick={()=>onSelect('all')}>全部主题</button></li>}
        {topics.map(topic=><li key={topic.id}>
          <button type="button" className="button" aria-pressed={selected===topic.id||(selected==='all'&&topics.length===1)} onClick={()=>onSelect(topic.id)}>{topic.name}</button>
          <button type="button" className="button button--icon news-topics__remove" aria-label={`取消关注 ${topic.name}`} disabled={busy} onClick={()=>remove(topic)}><X size={15}/></button>
        </li>)}
      </ul>}
      <button ref={addButton} type="button" className="button button--ghost" aria-expanded={editing} disabled={busy} onClick={()=>setEditing(value=>!value)}><Plus size={16}/>添加主题</button>
    </div>
    {editing&&<form className="news-topics__form" onSubmit={add}>
      <Field label="新闻主题"><input autoFocus placeholder="例如 半导体设备" maxLength={40} required value={name} onChange={event=>setName(event.target.value)}
        onKeyDown={event=>{if(event.key==='Enter'&&(event.nativeEvent.isComposing||event.keyCode===229))event.preventDefault();}}/></Field>
      <button type="submit" className="button button--primary" disabled={busy||!name.trim()}>关注</button>
    </form>}
    <ErrorBox message={error}/>
    {feedback&&<p className="form-note" role="status">{feedback}</p>}
  </section>;
}
