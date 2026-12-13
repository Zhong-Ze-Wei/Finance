import { useState, type FormEvent } from 'react';
import { Check, CircleAlert, LoaderCircle, Plus } from 'lucide-react';
import type { Channel, Dashboard, Rule, RuleState } from '../shared/contracts.ts';
import { comparisonSymbol, metricLabels, metricUnit, ruleDisplayName } from '../shared/rule-presentation.ts';
import { api, ApiError, json } from './api.ts';
import { ChannelForm } from './ChannelForm.tsx';
import ChannelPicker from './ChannelPicker.tsx';
import { mergeChannelSelections, notificationPlan, ruleDeliveryStatus } from './channel-selection.ts';
import { ErrorBox, Modal } from './components.tsx';

export default function RuleDeliveryEditor({ rule, state, dashboard, backLabel, onClose, onSaved, onChannelSaved, onRead }: {
  rule: Rule; state?: RuleState; dashboard: Dashboard; backLabel?: string;
  onClose: () => void; onSaved: (rule: Rule) => void; onChannelSaved: (channel: Channel) => void;
  onRead: () => Promise<Dashboard | undefined>;
}) {
  const [base, setBase] = useState(rule);
  const [selected, setSelected] = useState(rule.channelIds);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<'save' | 'read' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [channelOpen, setChannelOpen] = useState(false);
  const dirty = selected.length !== base.channelIds.length || selected.some(id => !base.channelIds.includes(id));
  const { channels, channelTests } = dashboard;
  const instrument = dashboard.positions.find(position=>position.id===base.positionId)?.instrument;
  const name = ruleDisplayName(base);
  const condition = [metricLabels[base.metric], comparisonSymbol(base), base.threshold, metricUnit(base.metric,instrument?.currency)].filter(Boolean).join(' ');
  const plan = notificationPlan(channels, selected);
  const delivery = ruleDeliveryStatus(channels, selected, channelTests);
  const action = base.mode==='once' && state?.fired
    ? '重新监控并再次触发后，才会按这里的设置投递。'
    : base.enabled ? '所选方式从下次规则触发起生效。' : '规则启用并触发后，才会按这里的设置投递。';
  const summary = plan.sending ? delivery.label
    : plan.preview ? '仅预览邮件' : plan.unavailable ? '渠道不可用，触发时仅记录' : '触发时仅记录';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || conflict || !dirty) return;
    setBusy('save'); setError('');
    try {
      const saved=await api<Rule>(`/rules/${encodeURIComponent(base.id)}`,json({ version:base.version,channelIds:selected },'PATCH'));
      onSaved(saved);
    } catch (cause) {
      setError((cause as Error).message);
      if (cause instanceof ApiError && (cause.code==='VERSION_CONFLICT' || cause.status===404)) setConflict(true);
    } finally {
      setBusy(null);
    }
  }

  async function reload() {
    if (busy) return;
    setBusy('read'); setError('');
    try {
      const fresh = await onRead();
      if (!fresh) {
        setError('暂时无法读取规则，渠道选择已保留。');
        return;
      }
      const latest = fresh.rules.find(item=>item.id===base.id);
      if (!latest) {
        setError('这条规则已删除。');
        return;
      }
      setSelected(mergeChannelSelections(base.channelIds, selected, latest.channelIds));
      setBase(latest);
      setConflict(false);
      setNotice('已读取最新规则并保留本次渠道选择，请核对后保存。');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return <>
    <Modal title="通知方式" backLabel={backLabel} suspended={channelOpen} variant="center" className="modal--rule-delivery"
      onClose={()=>{if(!busy)onClose();}}>
      <form className="form" onSubmit={submit}>
        <div className="rule-delivery-editor__identity">
          <strong>{name}</strong>
          {instrument && <small>{instrument.name} · {instrument.symbol}</small>}
          {!name.includes(condition) && <small>{condition}</small>}
        </div>
        <ErrorBox message={error}/>
        {notice && <p className="form-note" role="status">{notice}</p>}
        {conflict && <button type="button" className="button" disabled={Boolean(busy)} onClick={()=>void reload()}>重新读取规则</button>}
        <ChannelPicker channels={channels} selectedIds={selected} onChange={setSelected} label="触发后发送到" disabled={Boolean(busy)} onChannelSaved={onChannelSaved}/>
        <div className="rule-delivery-editor__summary" role="status">
          <strong>{summary}</strong>
          <p>{action}</p>
          {delivery.caution.map(message=><p key={message} className="rule-delivery-editor__caution"><CircleAlert size={14} aria-hidden="true"/>{message}</p>)}
        </div>
        <div className="modal__actions rule-delivery-editor__actions">
          <button type="button" className="text-button" disabled={Boolean(busy)}
            onClick={event=>{event.currentTarget.focus({preventScroll:true});setChannelOpen(true);}}><Plus size={16}/>添加渠道</button>
          <button type="button" className="button" disabled={Boolean(busy)} onClick={onClose}>取消</button>
          <button className="button button--primary" disabled={Boolean(busy) || !dirty || conflict}>
            {busy==='save'?<LoaderCircle size={16} className="spin"/>:<Check size={16}/>}保存方式
          </button>
        </div>
      </form>
    </Modal>
    {channelOpen && <ChannelForm backLabel="返回通知方式" onClose={()=>setChannelOpen(false)} onSaved={channel=>{onChannelSaved(channel);if(channel.enabled)setSelected(ids=>[...new Set([...ids,channel.id])]);}}/>}
  </>;
}
