import { useEffect, useState, type FormEvent } from 'react';
import { LoaderCircle, LockKeyhole } from 'lucide-react';
import { InstallGuide } from './InstallGuide.tsx';
import { api, json, setToken } from './api.ts';
import { ErrorBox, Field } from './components.tsx';
import { announceSessionChange, invitationInUrl } from './workspace-session.ts';

export default function Login({onLogin}:{onLogin:()=>void}) {
  const [invitation]=useState(invitationInUrl);
  const [managed,setManaged]=useState(Boolean(invitation));
  const [login,setLogin]=useState('');
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);

  useEffect(()=>{
    if(invitation)return;
    const request=new AbortController();
    void api<{accountsEnabled?:boolean}>('/auth/status',{signal:request.signal}).then(res=>{if(!request.signal.aborted)setManaged(!!res.accountsEnabled);}).catch(()=>{});
    return ()=>request.abort();
  },[invitation]);

  function leaveInvitation(){
    const clean=window.location.pathname+window.location.search;
    window.history.replaceState(null,'',clean);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);setError(null);setToken('');
    try{
      await api(invitation?'/auth/activate':'/auth/login',json(invitation?{invitation,password}:{login,password}));
      if(invitation)leaveInvitation();
      if(managed){announceSessionChange();window.location.reload();}
      else onLogin();
    }catch(error){setError((error as Error).message);}
    finally{setBusy(false);}
  }

  return <main className="login"><div className="login__card panel">
    <LockKeyhole size={26}/><h1>{invitation?'接受工作区邀请':'持仓观察'}</h1>
    <p>{invitation?'设置密码后进入你的私有工作区。':managed?'登录后查看自己的资产和盈亏。':'输入密码登录。'}</p>
    <form className="form" onSubmit={submit}>
      <ErrorBox message={error}/>
      {managed&&!invitation&&<Field label="用户名" hint="原有管理员可留空。"><input value={login} onChange={event=>setLogin(event.target.value)} autoComplete="username" autoCapitalize="none" maxLength={32}/></Field>}
      <Field label={invitation?'设置密码':'密码'} hint={invitation?'至少 12 位。':undefined}><input type="password" autoFocus={!!invitation} autoComplete={invitation?'new-password':'current-password'} value={password} onChange={event=>setPassword(event.target.value)} minLength={invitation?12:undefined} required/></Field>
      <button className="button button--primary" disabled={busy}>{busy&&<LoaderCircle className="spin" size={18}/>} {invitation?'接受邀请':'登录'}</button>
      {invitation&&<button type="button" className="text-button" onClick={()=>{leaveInvitation();window.location.reload();}}>返回登录</button>}
    </form>
    {!invitation && <InstallGuide/>}
  </div></main>;
}
