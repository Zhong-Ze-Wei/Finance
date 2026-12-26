import { useId, useRef, useState } from 'react';
import { ChannelIcon } from './ChannelCatalog.tsx';
import { Plus } from 'lucide-react';
import type { Channel } from '../shared/contracts.ts';
import { api, json } from './api.ts';
import { channelChoices, changeChannelSelection } from './channel-selection.ts';

export default function ChannelPicker({ channels, selectedIds, onChange, label, disabled, onChannelSaved }: {
  channels: Channel[]; selectedIds: string[]; onChange: (ids: string[]) => void; label: string; disabled?: boolean;
  onChannelSaved?: (channel: Channel) => void;
}) {
  const [added,setAdded] = useState<Channel[]>([]);
  const [open,setOpen] = useState(false);
  const [address,setAddress] = useState('');
  const [senderId,setSenderId] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const id = useId();
  const available = [...channels,...added.filter(item=>!channels.some(channel=>channel.id===item.id))];
  const choices = channelChoices(available, selectedIds);
  const senders = channels.filter(channel=>channel.enabled && channel.kind==='email' && !channel.config.preview);
  const sender = senders.find(channel=>channel.id===senderId) ?? senders.find(channel=>selectedIds.includes(channel.id)) ?? senders[0];
  const latestSelection = useRef(selectedIds);
  latestSelection.current = selectedIds;
  async function addRecipient() {
    if (busy || disabled) return;
    const to = address.trim();
    if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(to) || to.length>254) {
      setError('请输入一个有效的收件邮箱。');
      input.current?.focus();
      return;
    }
    if (!sender) return;
    setBusy(true); setError('');
    try {
      const channel = await api<Channel>(`/channels/${encodeURIComponent(sender.id)}/recipients`,json({to,version:sender.version}));
      setAdded(items=>[...items.filter(item=>item.id!==channel.id),channel]);
      onChannelSaved?.(channel);
      onChange(changeChannelSelection(latestSelection.current,channel.id,true));
      closeRecipient();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function closeRecipient() {
    setOpen(false); setAddress(''); setError('');
    requestAnimationFrame(()=>launch.current?.focus({preventScroll:true}));
  }

  return <fieldset className="channel-options" disabled={disabled}><legend>{label}</legend>
    {choices.map(channel => <label key={channel.id} className="checkbox">
      <input type="checkbox" checked={channel.selected} onChange={event => onChange(changeChannelSelection(selectedIds, channel.id, event.target.checked))} />
      <span className="channel-option-label">
        <ChannelIcon kind={channel.kind} size={15}/>
        <span>{channel.recipient ?? channel.name}{channel.missing ? '（不可用）' : !channel.enabled ? '（已停用）' : channel.preview ? '（仅预览）' : ''}
          {channel.recipient && channel.recipient!==channel.name && <small className="channel-recipient-name">{channel.name}</small>}
          {channel.deliveryIssues > 0 && <small className="channel-delivery-issue">有 {channel.deliveryIssues} 条投递待处理。</small>}
        </span>
      </span>
    </label>)}
    {!choices.length && <p className="muted">添加本机通知、微信或邮箱等渠道。未选择时只在站内记录。</p>}
    {onChannelSaved && sender && <>
      <button ref={launch} type="button" className="text-button" aria-expanded={open} aria-controls={id}
        onClick={()=>open ? closeRecipient() : (setOpen(true),requestAnimationFrame(()=>input.current?.focus()))}><Plus size={15}/>添加收件邮箱</button>
      <div id={id} className="channel-recipient-form" hidden={!open}>
        {open && <>
          {senders.length>1 && <label>使用发件渠道<select value={sender.id} onChange={event=>setSenderId(event.target.value)} disabled={busy}>
            {senders.map(channel=><option key={channel.id} value={channel.id}>{channel.name}</option>)}
          </select></label>}
          <label>收件邮箱<input ref={input} inputMode="email" autoComplete="off" value={address} disabled={busy}
            placeholder="name@example.com" onChange={event=>setAddress(event.target.value)}
            onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void addRecipient();}}}/></label>
          {sender.config.transport==='emailjs' && <small className="form-note">EmailJS 模板的 To Email 需使用 { '{{to_email}}' }。</small>}
          {error && <p className="form-note" role="alert">{error}</p>}
          <button type="button" className="button" disabled={busy} onClick={()=>void addRecipient()}>{busy?'正在添加…':'添加并选中'}</button>
        </>}
      </div>
    </>}
  </fieldset>;
}
