import { useState } from 'react';
import { BellRing, ChevronDown, Plus } from 'lucide-react';
import type { Channel, MovementPreferences } from '../shared/contracts.ts';
import { api, ApiError, json } from './api.ts';
import ChannelPicker from './ChannelPicker.tsx';

type Props = {
  preferences: MovementPreferences; channels: Channel[];
  onSaved: (prefs: MovementPreferences) => void; onReload: () => void; onAdd: (trigger: HTMLButtonElement) => void;
};

export function FundNotifications({preferences,channels,onSaved,onReload,onAdd}:Props) {
  const current = preferences.fundChannels ?? [];
  const available = channels.filter(c=>c.enabled && (c.kind!=='email' || c.config.preview===false));
  const [draft, select] = useState<{version:number; channels:{id:string;version:number}[]}>();
  const [busy,setBusy] = useState(false);
  const [error,warn] = useState('');
  const [notice,say] = useState('');
  const choices = draft?.version===preferences.version ? draft.channels : current;
  const selected = choices.map(c=>c.id);
  const outdated = choices.some(c=>!available.some(next=>next.id===c.id && next.version===c.version))
    || current.some(c=>!available.some(next=>next.id===c.id && next.version===c.version));
  const invalid = selected.some(id=>!available.some(c=>c.id===id));
  const changed = outdated || selected.length!==current.length || selected.some(id=>!current.some(c=>c.id===id));
  const label = !preferences.threshold ? '先开启涨跌提醒' : outdated ? '需重新确认渠道' :
    current.length ? '±'+preferences.threshold+'% · '+current.length+' 个渠道' : '未开启';
  function pick(ids:string[]) {
    select({version:preferences.version, channels:ids.map(id=>({id,version:available.find(c=>c.id===id)?.version ?? 0}))});
    warn(''); say('');
  }
  async function save(){
    if (invalid || busy || !changed) return;
    setBusy(true); warn(''); say('');
    try {
      if (outdated && selected.length && !window.confirm('渠道配置已变化，确认向当前选中的接收方发送后续基金波动通知吗？')) return;
      const fundChannels = selected.map(id=>({id,version:available.find(c=>c.id===id)!.version}));
      const saved = await api<MovementPreferences>('/portfolio/movement',json({
        version:preferences.version,threshold:preferences.threshold,fundChannels,
      },'PATCH'));
      select(undefined);
      onSaved(saved);
      say(fundChannels.length?'已保存。下次公布新净值时开始检查。':'基金波动外发已关闭。');
    } catch (e) {
      if (e instanceof ApiError && e.status===409) onReload();
      warn((e as Error).message);
    } finally {setBusy(false);}
  }
  return <details className="nc-funds">
    <summary><BellRing size={17}/><strong>基金波动通知</strong><span>{label}</span><ChevronDown size={16}/></summary>
    {preferences.threshold ? <div>
      <p>任一持有基金的新净值较前一期上涨或下跌达到 <b>{preferences.threshold}%</b> 时通知。全部账户生效，同一基金每个净值日最多一次，不补发历史。在「持仓波动」可改幅度。</p>
      {outdated && <p role="status">已保存的渠道有变化，受影响的渠道已暂停。请核对接收方，再保存选择。</p>}
      {invalid && <p role="alert">请取消不可用的渠道，或先恢复渠道。</p>}
      {(available.length>0 || selected.length>0) && <ChannelPicker label="接收渠道" channels={channels.filter(c=>available.includes(c)||selected.includes(c.id))} selectedIds={selected}
        onChange={pick} disabled={busy}/>}
      {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      <div className="nc-inline">
        <button type="button" disabled={busy} className="text-button" onClick={e=>onAdd(e.currentTarget)}><Plus size={15}/>添加渠道</button>
        {!!(available.length || current.length) && <button type="button" className="button button--primary" disabled={busy || invalid || !changed}
          onClick={()=>void save()}>{busy?'正在保存…':selected.length?'保存基金通知':current.length?'关闭外发':'选择接收渠道'}</button>}
      </div>
    </div> : <p>请先在「持仓波动 → 单只涨跌提醒」中选择幅度。</p>}
  </details>;
}
