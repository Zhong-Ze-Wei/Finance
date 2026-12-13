import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, LogOut, Plus, UserRound } from 'lucide-react';
import type { AccountInvitation, AccountViewer, ManagedAccount } from '../shared/accounts.ts';
import type { Channel } from '../shared/contracts.ts';
import { api, dateTime, json } from './api.ts';
import { ErrorBox, Field, Loading } from './components.tsx';
import AlertIntegrations from './AlertIntegrations.tsx';

type Confirmation = {member:ManagedAccount;action:'disable'|'revoke'};

export default function AccountSettings({viewer,channels,onOpenChannels,onSignOut}:{viewer:AccountViewer;channels:Channel[];onOpenChannels:()=>void;onSignOut?:()=>void}) {
  const [members,setMembers]=useState<ManagedAccount[]|null>(null);
  const [login,setLogin]=useState('');
  const [inviting,setInviting]=useState(false);
  const [invitation,setInvitation]=useState<AccountInvitation|null>(null);
  const [copied,setCopied]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [feedback,setFeedback]=useState('');
  const [confirm,setConfirm]=useState<Confirmation|null>(null);
  const [refresh,setRefresh]=useState(0);

  useEffect(()=>{
    if(viewer.role!=='owner')return;
    const request=new AbortController();
    void api<{members:ManagedAccount[]}>('/account/members',{signal:request.signal}).then(result=>{
      if(!request.signal.aborted)setMembers(result.members);
    }).catch(error=>{if(!request.signal.aborted)setError(error.message);});
    return ()=>request.abort();
  },[viewer.role,refresh]);

  async function perform(work:()=>Promise<void>) {
    if(busy)return;
    setBusy(true);setError(null);setFeedback('');
    try{await work();setRefresh(value=>value+1);}
    catch(error){setError((error as Error).message);}
    finally{setBusy(false);}
  }

  async function createInvite(event:FormEvent) {
    event.preventDefault();
    await perform(async()=>{
      setInvitation(await api<AccountInvitation>('/account/members',json({login})));
      setCopied(false);setLogin('');setInviting(false);
    });
  }

  function reissue(member: ManagedAccount) {
    void perform(async()=>{
      setInvitation(await api<AccountInvitation>(`/account/members/${encodeURIComponent(member.id)}/invitation`,json({})));
      setCopied(false);
    });
  }

  function changeStatus(member:ManagedAccount,status:'active'|'disabled') {
    void perform(async()=>{
      await api(`/account/members/${encodeURIComponent(member.id)}`,json({version:member.version,status},'PATCH'));
      setFeedback(status==='active'?`${member.login} 已启用。`:`${member.login} 已停用。`);
      setConfirm(null);
    });
  }

  function revoke(member:ManagedAccount) {
    void perform(async()=>{
      const result=await api<{revoked:number}>(`/account/members/${encodeURIComponent(member.id)}/revoke`,json({}));
      setFeedback(`${member.login} 的 ${result.revoked} 个会话已撤销。`);
      setConfirm(null);
    });
  }

  const link=invitation?new URL(import.meta.env.BASE_URL,window.location.origin):null;
  if(link&&invitation)link.hash='invite='+invitation.code;

  return <div className="account-settings">
    <section className="account-settings__card" aria-labelledby="account-title">
      <div><h2 id="account-title"><UserRound size={18}/> 当前账户</h2><strong>{viewer.login??'原有管理员'}</strong><p>私有工作区</p></div>
      {onSignOut&&<button className="button button--ghost" onClick={onSignOut}><LogOut size={16}/>退出登录</button>}
    </section>
    <AlertIntegrations channels={channels} onOpenChannels={onOpenChannels}/>
    {viewer.role==='owner'&&<section aria-labelledby="members-title">
      <div className="account-settings__heading"><h2 id="members-title">成员</h2><button className="button" onClick={()=>setInviting(value=>!value)} aria-expanded={inviting}><Plus size={16}/>邀请成员</button></div>
      <ErrorBox message={error}/>
      {feedback&&<p className="notice" role="status">{feedback}</p>}
      {inviting&&<form className="account-settings__invite" onSubmit={createInvite}>
        <Field label="用户名" hint="3–32 位字母、数字、点、下划线或连字符。"><input autoFocus value={login} onChange={event=>setLogin(event.target.value)} minLength={3} maxLength={32} required/></Field>
        <button className="button button--primary" disabled={busy}>生成邀请</button>
      </form>}
      {link&&invitation&&<div className="account-settings__ticket">
        <Field label={`${invitation.member.login} 的一次性链接`} hint={`有效至 ${dateTime(invitation.expiresAt)}`}><input readOnly value={link.href} onFocus={event=>event.target.select()}/></Field>
        <button className="button" onClick={async()=>{try{await navigator.clipboard.writeText(link.href);setCopied(true);}catch{setError('剪贴板不可用，可手动选中并复制链接。');}}}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'已复制':'复制链接'}</button>
      </div>}
      {!members&&!error&&<Loading text="正在读取成员…"/>}
      {members?.length===0&&<p className="muted">还没有邀请成员。</p>}
      {members&&members.length>0&&<ul className="account-settings__members">{members.map(member=>{
        const state=member.status==='invited'?(member.inviteExpiresAt&&Date.parse(member.inviteExpiresAt)<=Date.now()?'邀请已过期':'待接受邀请'):
          member.status==='active'?'已启用':'已停用';
        return <li key={member.id}>
          <div className="account-settings__card"><div><strong>{member.login}</strong><p>{state}</p></div>
          <div className="account-settings__actions">
            {member.status==='invited'&&<button className="button" disabled={busy} onClick={()=>reissue(member)}>重新邀请</button>}
            {member.status==='active'&&<><button className="button" disabled={busy} onClick={()=>setConfirm({member,action:'revoke'})}>撤销会话</button><button className="button" disabled={busy} onClick={()=>setConfirm({member,action:'disable'})}>停用</button></>}
            {member.status==='disabled'&&<button className="button" disabled={busy} onClick={()=>changeStatus(member,'active')}>启用</button>}
          </div></div>
          {confirm?.member.id===member.id&&<div className="account-settings__confirm">
            <p>{confirm.action==='disable'?'停用后结束该成员的会话并暂停后续后台通知。':'撤销后该成员需要重新登录，后台提醒继续运行。'}</p>
            <button className="button" disabled={busy} onClick={()=>setConfirm(null)}>取消</button>
            <button className="button button--primary" disabled={busy} onClick={()=>confirm.action==='disable'?changeStatus(member,'disabled'):revoke(member)}>{confirm.action==='disable'?'确认停用':'确认撤销'}</button>
          </div>}
        </li>;
      })}</ul>}
    </section>}
  </div>;
}
