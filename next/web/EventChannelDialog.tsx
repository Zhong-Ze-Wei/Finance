import { lazy, Suspense, useState } from 'react';
import type { Channel, ChannelTestRecord } from '../shared/contracts.ts';
import ChannelConnection, { checkEmailChannel, testChannel, type AccountCheck } from './ChannelConnection.tsx';
import type { ChannelTest } from './channel-test.ts';
import { Loading, Modal } from './components.tsx';

const ChannelForm = lazy(()=>import('./ChannelForm.tsx').then(({ChannelForm})=>({default:ChannelForm})));

export default function EventChannelDialog({channel,saved,demoMode,onClose,onSaved,onRefresh}: {
  channel?:Channel; saved?:ChannelTestRecord; demoMode:boolean; onClose:()=>void;
  onSaved:(channel:Channel)=>void; onRefresh:()=>void;
}) {
  const [local,setLocal] = useState<ChannelTest>();
  const [account,setAccount] = useState<AccountCheck>();
  const [busy,setBusy] = useState('');
  const [editing,setEditing] = useState<Channel>();
  async function test(current: Channel) {
    if (busy) return;
    setBusy(current.id);
    setLocal({version:current.version});
    try {
      setLocal(await testChannel(current));
      onRefresh();
    } catch(error) {
      setLocal({version:current.version,error:(error as Error).message});
    } finally { setBusy(''); }
  }
  async function check(current: Channel) {
    if (busy) return;
    setBusy(`check:${current.id}`);
    try { setAccount(await checkEmailChannel(current)); }
    catch(error) { setAccount({version:current.version,message:(error as Error).message}); }
    finally { setBusy(''); }
  }
  return <>
    <Modal title="当前通知渠道" subtitle={channel?.name} backLabel="返回投递详情" onClose={onClose}
      suspended={Boolean(editing)} restoreFocus={false} variant="center" className="modal--event-channel">
      {channel ? <>
        {(!channel.enabled || channel.config.preview) && <p className="form-note">{channel.enabled?'仅预览':'渠道已停用'}</p>}
        <ChannelConnection channel={channel} saved={saved} local={local} account={account} busy={busy} demoMode={demoMode}
          onTest={()=>void test(channel)} onCheck={()=>void check(channel)}
          onEdit={(next,trigger)=>{trigger.focus({preventScroll:true});setEditing(next);}}/>
      </> : <p className="notice">当前渠道已移除。</p>}
    </Modal>
    {editing && <Suspense fallback={<Modal title="编辑渠道" backLabel="返回当前渠道" onClose={()=>setEditing(undefined)} variant="center">
      <Loading text="正在打开渠道设置…"/>
    </Modal>}>
      <ChannelForm channel={editing} backLabel="返回当前渠道" onClose={()=>setEditing(undefined)} onSaved={onSaved}/>
    </Suspense>}
  </>;
}
