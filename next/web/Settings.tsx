import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, ChevronRight, CircleAlert, Clock3, Download, LoaderCircle, LogOut, Mail, Newspaper, Plus, Server, ShieldCheck, Sparkles, Trash2, Upload, UserRound, BellRing } from 'lucide-react';
import type { AppSettings, Channel, Dashboard, EventRecord } from '../shared/contracts.ts';
import { api, dateTime, formatNumber, json } from './api.ts';
import { ErrorBox, Field, Modal, Toggle } from './components.tsx';
import { ChannelForm, ImportForm } from './forms.tsx';
import { channelNames, isPushKind, type ChannelKind } from '../shared/channels.ts';
import { ChannelCatalog, ChannelIcon } from './ChannelCatalog.tsx';
import { FundNotifications } from './FundNotifications.tsx';
import ChannelPicker from './ChannelPicker.tsx';
import AlertApiExample from './AlertApiExample.tsx';
import { notificationPlan } from './channel-selection.ts';
import { schedulerStatus } from './scheduler-status.ts';
import ChannelConnection, { checkEmailChannel, testChannel, type AccountCheck } from './ChannelConnection.tsx';
import type { ChannelTest } from './channel-test.ts';
import Observations from './Observations.tsx';
import AccountSettings from './AccountSettings.tsx';
import { DisplaySettings } from './PortfolioDisplay.tsx';
import { PanelsTopLeft } from 'lucide-react';

export type SettingsTab = 'display' | 'channels' | 'ai' | 'news' | 'background' | 'data' | 'account';

const groups = [
  ['display', '首页显示', PanelsTopLeft],
  ['channels', '通知渠道', BellRing], ['ai', 'AI 搜索', Sparkles], ['news', '新闻', Newspaper],
  ['background', '后台与报告', Clock3], ['data', '数据与诊断', Server], ['account', '账户', UserRound],
] as const;

type AiConnection = { draft: AppSettings['ai'] } & ({ model: string; cached: boolean } | { error: string });

export default function Settings({ dashboard, onClose, suspended = false, onSaved, notify, onSignOut, onOpenDeliveryIssues, onOpenConnectionTests, onOpenTestEvent, initialTab = 'channels' }: { dashboard: Dashboard; onClose: () => void; suspended?: boolean; onSaved: (saved?:AppSettings) => void; onSignOut?:()=>void; onOpenDeliveryIssues: (channelId?: string) => void; onOpenConnectionTests: () => void; onOpenTestEvent: (event: EventRecord) => void; notify: (text: string, error?: boolean) => void; initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [settings, setSettings] = useState<AppSettings>(() => ({ ...dashboard.settings, ai: { ...dashboard.settings.ai, apiKey: '' } }));
  const [feeds, setFeeds] = useState(() => dashboard.settings.news.feeds.map(feed => `${feed.name} | ${feed.url} | ${feed.tier}`).join('\n'));
  const [busy, setBusy] = useState(''); const [error, setError] = useState<string | null>(null);
  const [aiConnection, setAiConnection] = useState<AiConnection | null>(null);
  const [channelTests, setChannelTests] = useState<Record<string, ChannelTest>>({});
  const [emailChecks, setEmailChecks] = useState<Record<string,AccountCheck>>({});
  const [channelModal, setChannelModal] = useState<Channel | ChannelKind | 'new' | null>(null);
  const [createReportChannel,setCreateReportChannel] = useState(false);
  const [importing, setImporting] = useState(false);
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{trigger: HTMLButtonElement; scrollTop: number} | null>(null);
  const [closedFundVersion, setClosedFundVersion] = useState<number>();
  const covered = suspended || Boolean(channelModal) || importing;
  const visibleGroups = dashboard.viewer ? groups : groups.filter(([key]) => key !== 'account');
  const editable = tab === 'ai' || tab === 'news' || tab === 'background';
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    const active = document.getElementById(`${id}-${tab}`);
    const strip = active?.parentElement;
    if (active && strip && strip.scrollWidth>strip.clientWidth) {
      active.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }, [tab,id]);
  useLayoutEffect(() => {
    if (covered || !returnTo.current) return;
    const {trigger, scrollTop} = returnTo.current;
    returnTo.current = null;
    if (content.current) content.current.scrollTop = scrollTop;
    const frame = requestAnimationFrame(() => {
      const available = trigger.isConnected && trigger.getClientRects().length > 0 && !trigger.disabled;
      (available ? trigger : document.getElementById(`${id}-${tab}`))?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [covered,id,tab]);
  function enter(trigger: HTMLButtonElement, next: () => void) {
    returnTo.current = {trigger, scrollTop: content.current?.scrollTop ?? 0};
    trigger.focus({preventScroll:true});
    next();
  }
  function selectTab(next: SettingsTab) { setTab(next); setError(null); }
  function moveTab(event: KeyboardEvent<HTMLElement>) {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const size = visibleGroups.length;
    const current = visibleGroups.findIndex(([key]) => key === tab);
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? size - 1 : (current + size + (previous ? -1 : 1)) % size;
    const [next] = visibleGroups[index];
    selectTab(next);
    document.getElementById(`${id}-${next}`)?.focus({preventScroll:true});
  }
  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => setSettings(s => ({ ...s, [key]: value }));
  const managedAi = settings.ai.credentialSource === 'server';
  const activeAi = dashboard.settings.ai;
  const aiDraftChanged = Boolean(settings.ai.apiKey) ||
    (['enabled','protocol','baseUrl','model','officialOnly','dailyLimit','timeoutMs'] as const).some(key=>settings.ai[key]!==activeAi[key]);
  const connection = aiConnection?.draft === settings.ai ? aiConnection : null;
  const channelIssues = dashboard.channels.reduce((total, channel) => total + (channel.activeDeliveryIssues ?? 0), 0);
  const otherIssues = Math.max(0, (dashboard.activeDeliveryIssueCount ?? 0) - channelIssues);
  const health = dashboard.health as { observedAt?: string; deliveryBacklog?: number; memoryRss?: number; uptimeSeconds?: number; scheduler?: { lastTickAt?: string; error?: string }; lastPoll?: { at?: string }; market?: Array<{ id: string; error?: string }> };
  async function testAi() {
    if (busy) return;
    const draft = settings.ai;
    setBusy('ai'); setAiConnection(null);
    try {
      const result = await api<{ model: string; cached: boolean }>('/ai/test', json({ai:draft}));
      setAiConnection({draft,...result});
    } catch (e) { setAiConnection({draft,error:(e as Error).message}); }
    finally { setBusy(''); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy('save'); setError(null);
    try {
      let change: Partial<AppSettings> = {};
      if (tab === 'ai') change = { ai: settings.ai };
      if (tab === 'news') {
        const parsedFeeds = feeds.split('\n').filter(line => line.trim()).map((line, index) => {
          const [name, url, tier] = line.split('|').map(value => value.trim());
          if (!url || !/^https?:\/\//.test(url)) throw new Error(`第 ${index + 1} 个信源格式不正确，请按“名称 | URL | media”填写。`);
          const existing = dashboard.settings.news.feeds.find(feed => feed.url === url);
          return { id: existing?.id || crypto.randomUUID(), name, url, tier: tier === 'official' ? 'official' as const : 'media' as const, keywords: existing?.keywords || [] };
        });
        change = { news: { ...settings.news, feeds: parsedFeeds } };
      }
      if (tab === 'background') change = { pollSeconds: settings.pollSeconds, staleAfterMinutes: settings.staleAfterMinutes, timezone: settings.timezone, reportHour: settings.reportHour, reportEnabled: settings.reportEnabled, reportFrequency: settings.reportFrequency ?? 'daily', reportChannelIds: settings.reportChannelIds };
      const saved = await api<AppSettings>('/settings', json(change, 'PUT'));
      if (change.ai) setSettings(value => value.ai === change.ai ? {...value,ai:saved.ai} : value);
      onSaved(saved); notify('设置已保存。');
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function test(channel: Channel) {
    setBusy(channel.id);
    setChannelTests(previous => ({ ...previous, [channel.id]: { version: channel.version } }));
    try {
      const result = await testChannel(channel);
      setChannelTests(previous=>({...previous,[channel.id]:result}));
      onSaved();
    } catch (e) {
      setChannelTests(previous => ({ ...previous, [channel.id]: { version: channel.version, error: (e as Error).message } }));
    } finally {
      setBusy('');
    }
  }
  async function checkEmailAccount(channel: Channel) {
    setBusy(`check:${channel.id}`);
    try {
      const result = await checkEmailChannel(channel);
      setEmailChecks(previous=>({...previous,[channel.id]:result}));
    } catch (e) {
      setEmailChecks(previous=>({...previous,[channel.id]:{version:channel.version,message:(e as Error).message}}));
    } finally { setBusy(''); }
  }
  async function removeChannel(channel: Channel) {
    if (!window.confirm(`删除渠道“${channel.name}”？相关规则需要选择其他通知渠道。`)) return;
    try { await api(`/channels/${channel.id}?version=${channel.version}`, { method: 'DELETE' }); onSaved(); notify('通知渠道已删除。'); } catch (e) { notify((e as Error).message, true); }
  }
  async function download() {
    setBusy('export');
    try { const result = await api('/export'); const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `holdings-backup-${new Date().toISOString().slice(0, 10)}.json`; anchor.click(); URL.revokeObjectURL(url); notify('数据已导出，请妥善保存。'); }
    catch (e) { notify((e as Error).message, true); } finally { setBusy(''); }
  }
  return <>
    <Modal title="设置" onClose={onClose} suspended={covered} wide variant="center" className={'modal--settings'+(tab==='channels'?' modal--settings-notices':'')}>
    <div className="settings">
    <div className="settings__tabs" role="tablist" aria-label="设置分组" onKeyDown={moveTab}>
      {visibleGroups.map(([key, label, Icon]) => <button type="button" key={key} id={`${id}-${key}`} role="tab" tabIndex={tab===key?0:-1} aria-selected={tab===key} aria-controls={`${id}-panel`} onClick={()=>selectTab(key)}><Icon size={16} aria-hidden="true"/>{label}</button>)}
    </div>
    <div className="settings__body" ref={content} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} tabIndex={0}>
    {tab==='display' && <DisplaySettings viewer={dashboard.viewer?.id}/>}
    <section hidden={tab !== 'channels'} className="settings__section channel-workspace" aria-labelledby="channels-title">
      <div className="channel-workspace__header"><h2 id="channels-title">通知渠道</h2><div className="channel-workspace__actions">
        <button className="button button--primary" onClick={event=>enter(event.currentTarget,()=>setChannelModal('new'))}><Plus size={16} />添加渠道</button>
        {dashboard.channels.length > 0 && <button className="text-button" onClick={event=>enter(event.currentTarget,onOpenConnectionTests)}>测试历史<ChevronRight size={15}/></button>}
      </div></div>
      <p className="nc-intro">{dashboard.channels.length ? '新渠道需在对应提醒中选中。服务受理后，请在接收端核对。' :
        '选一个接收方式，按指引完成测试，再决定哪些提醒要发到这里。'}</p>
      {(!!dashboard.fundHoldings?.length || !!dashboard.movement?.fundChannels?.length) && dashboard.movement && <FundNotifications preferences={dashboard.movement} channels={dashboard.channels}
        onSaved={prefs=>{
          if (!prefs.fundChannels?.length && !dashboard.fundHoldings?.length) setClosedFundVersion(prefs.version);
          onSaved();
        }} onReload={()=>onSaved()} onAdd={trigger=>enter(trigger,()=>setChannelModal('new'))}/>}
      {closedFundVersion !== undefined && closedFundVersion === dashboard.movement?.version && !dashboard.fundHoldings?.length &&
        <p className="nc-intro" role="status">基金波动外发已关闭。</p>}
      {dashboard.channels.length ? <div className="channel-grid">{dashboard.channels.map(channel => {
        const email = channel.kind === 'email';
        const preview = email && Boolean(channel.config.preview);
        const provider = email ? preview ? '仅预览' : channel.config.transport === 'emailjs' ? 'EmailJS' : 'SMTP' : channelNames[channel.kind];
        const boundRules = dashboard.rules.filter(rule => rule.channelIds.includes(channel.id)).length;
        const boundReport = dashboard.settings.reportChannelIds.includes(channel.id);
        const indexCount = dashboard.indexPlans?.filter(plan=>plan.channelId===channel.id).length;
        const fund = dashboard.movement?.fundChannels?.some(c=>c.id===channel.id);
        const binding = [fund ? '基金波动' : '', indexCount ? indexCount+' 个指数计划' : '',boundRules ? `${boundRules} 条规则` : '', boundReport ? '定时报告' : ''].filter(Boolean).join('、');
        const issues = channel.activeDeliveryIssues ?? 0;
        return <article key={channel.id} className="channel-tile" aria-labelledby={`channel-${channel.id}`}>
          <header className="channel-tile__head">
            <span className="channel-tile__icon" aria-hidden="true"><ChannelIcon kind={channel.kind} size={21}/></span>
            <div><h3 id={`channel-${channel.id}`}>{channel.name}</h3><p>{isPushKind(channel.kind) ? (provider===channel.name?'':provider+' · ')+(channel.config.details?'含正文':'隐藏详情') : provider}</p></div>
            <button className="button button--icon button--ghost channel-tile__delete" aria-label={`删除 ${channel.name}`} onClick={() => void removeChannel(channel)}><Trash2 size={16} /></button>
          </header>
          <div className="channel-tile__meta">
            {email && !preview && <span className="channel-tile__recipient"><Mail size={14} aria-hidden="true" />{String(channel.config.to || '尚未设置收件人')}</span>}
            <span className="channel-tile__enabled" data-enabled={channel.enabled}>{channel.enabled ? '已启用' : '已停用'}</span>
            <span>{binding ? `已绑定 ${binding}` : '可在提醒或报告中选择'}</span>
          </div>
          {issues > 0 && <button className="channel-tile__issue" onClick={event=>enter(event.currentTarget,()=>onOpenDeliveryIssues(channel.id))}><CircleAlert size={16} aria-hidden="true"/><span>{issues} 条投递待处理</span><ChevronRight size={15} aria-hidden="true"/></button>}
          <ChannelConnection channel={channel} saved={dashboard.channelTests?.[channel.id]} local={channelTests[channel.id]} account={emailChecks[channel.id]}
            busy={busy} demoMode={dashboard.settings.demoMode} onTest={()=>void test(channel)} onCheck={()=>void checkEmailAccount(channel)}
            onEdit={(edited,trigger)=>enter(trigger,()=>setChannelModal(edited))}
            onOpenTestEvent={(test,trigger)=>enter(trigger,()=>onOpenTestEvent(test))}/>
        </article>;
      })}</div> : <ChannelCatalog choose={(kind,trigger)=>enter(trigger,()=>setChannelModal(kind))}/>}
      {otherIssues > 0 && <button className="text-button" onClick={event=>enter(event.currentTarget,()=>onOpenDeliveryIssues())}>其他投递待处理（{otherIssues}）<ChevronRight size={15}/></button>}
    </section>
    <form id={`${id}-form`} hidden={!editable} onSubmit={save} className="settings__form"><ErrorBox message={error} />
      {tab === 'ai' && <section className="settings__section"><div className="panel__header"><div><h2>AI 与智能搜索</h2><p>用于标的识别、新闻筛选和深度分析；价格提醒独立运行。</p></div><Toggle checked={settings.ai.enabled} onChange={value => update('ai', { ...settings.ai, enabled: value })} label="启用 AI" /></div>
        <div className="ai-active"><p>{activeAi.enabled ? <>当前生效 <strong>{activeAi.model || '未选择模型'}</strong></> : 'AI 已关闭'}</p>{aiDraftChanged && <span>有未保存修改</span>}</div>
        <div className="model-options" role="group" aria-label="AI 模型">{[['DeepSeek-V4.1-Flash-1017','DeepSeek Flash'],['GLM-5.3-Flash','GLM Flash']].map(([id,name]) => <button type="button" key={id} className={`model-option ${settings.ai.model === id ? 'is-active' : ''}`} aria-pressed={settings.ai.model===id} onClick={() => update('ai',{...settings.ai,model:id,baseUrl:'https://aiping.cn/api/v1',protocol:'openai',officialOnly:true})}><Sparkles size={20}/><strong>{name}</strong><small>{id}</small></button>)}</div>
        {managedAi ? <p className="credential-note"><ShieldCheck size={17}/>密钥由服务器保管 · 固定官方渠道</p> : <details className="advanced-settings"><summary>自定义模型与接口</summary><div className="form__grid"><Field label="接口协议"><div className="segmented">{(['openai','anthropic'] as const).map(protocol=><button type="button" key={protocol} className={settings.ai.protocol===protocol?'is-active':''} aria-pressed={settings.ai.protocol===protocol} onClick={()=>update('ai',{...settings.ai,protocol,officialOnly:false})}>{protocol==='openai'?'OpenAI 兼容':'Anthropic'}</button>)}</div></Field><Field label="模型"><input value={settings.ai.model} onChange={e=>update('ai',{...settings.ai,model:e.target.value})}/></Field><Field label="API Base URL"><input type="url" value={settings.ai.baseUrl} onChange={e=>update('ai',{...settings.ai,baseUrl:e.target.value,officialOnly:false})}/></Field><Field label="API Key" hint="留空保留密钥。已保存的密钥不会返回到浏览器。"><input type="password" autoComplete="new-password" value={settings.ai.apiKey} onChange={e=>update('ai',{...settings.ai,apiKey:e.target.value})} placeholder="输入新密钥以替换"/></Field></div></details>}
        <Field label="每日调用上限"><input type="number" min="1" max="10000" value={settings.ai.dailyLimit} onChange={e => update('ai', { ...settings.ai, dailyLimit: Number(e.target.value) })} /></Field>
      </section>}
      {tab === 'news' && <section className="settings__section"><div className="panel__header"><div><h2>新闻分析</h2><p>先去重与筛选，再归组为事件。关闭后停止采集和自动分析。</p></div><Toggle checked={settings.news.enabled} onChange={value => update('news', { ...settings.news, enabled: value })} label="启用新闻模块" /></div>
        <div className="form__grid"><Field label="抓取间隔（分钟）"><input type="number" min="5" max="10080" value={settings.news.intervalMinutes} onChange={e => update('news', { ...settings.news, intervalMinutes: Number(e.target.value) })} /></Field><Field label="每批最多处理条数"><input type="number" min="1" max="50" value={settings.news.maxItems} onChange={e => update('news', { ...settings.news, maxItems: Number(e.target.value) })} /></Field></div>
        <div className="setting-row"><div><strong>自动分析新内容</strong><p>只处理有材料的候选，页面刷新不会重复调用模型。</p></div><Toggle checked={settings.news.autoAnalyze} onChange={value => update('news', { ...settings.news, autoAnalyze: value })} label="自动分析新闻" /></div>
        <div className="setting-row"><div><strong>两次独立评分</strong><p>复核重要性评分，会增加模型调用次数。</p></div><Toggle checked={settings.news.doubleScore} onChange={value => update('news', { ...settings.news, doubleScore: value })} label="两次独立评分" /></div>
        <Field label="自定义 RSS 信源" hint="每行一条：名称 | https://… | media（媒体）或 official（一手来源）。"><textarea className="mono" rows={4} value={feeds} onChange={e => setFeeds(e.target.value)} placeholder={'基金公告 | https://example.com/feed.xml | official'} /></Field>
      </section>}
      {tab === 'background' && <section className="settings__section"><div className="panel__header"><div><h2>后台与定时报告</h2><p>服务器负责行情检查和投递，无需保持网页打开。</p></div><Server size={22} /></div>
        <div className="form__grid"><Field label="行情检查间隔（秒）"><input type="number" min="30" max="86400" value={settings.pollSeconds} onChange={e => update('pollSeconds', Number(e.target.value))} /></Field><Field label="行情有效期（分钟）"><input type="number" min="1" max="1440" value={settings.staleAfterMinutes} onChange={e => update('staleAfterMinutes', Number(e.target.value))} /></Field><Field label="报告时区"><input value={settings.timezone} onChange={e => update('timezone', e.target.value)} placeholder="Asia/Shanghai" /></Field><Field label="报告时间（小时，0–23）"><input type="number" min="0" max="23" value={settings.reportHour} onChange={e => update('reportHour', Number(e.target.value))} /></Field></div>
        <div className="setting-row"><div><strong>定时持仓报告</strong><p>汇总持仓盈亏和已发生的提醒，新闻启用时附相关事件。</p></div><Toggle checked={settings.reportEnabled} onChange={value => update('reportEnabled', value)} label="启用定时报告" /></div>
        <div className="segmented" role="group" aria-label="定时报告频率">
          <button type="button" aria-pressed={settings.reportFrequency !== 'weekly'} onClick={() => update('reportFrequency', 'daily')}>每天</button>
          <button type="button" aria-pressed={settings.reportFrequency === 'weekly'} onClick={() => update('reportFrequency', 'weekly')}>每周日</button>
        </div>
        <ChannelPicker channels={dashboard.channels} selectedIds={settings.reportChannelIds} onChange={ids => update('reportChannelIds', ids)} label="报告发送到" onChannelSaved={()=>onSaved()} />
        <button type="button" className="text-button" onClick={event=>enter(event.currentTarget,()=>{setCreateReportChannel(true);setChannelModal('new');})}>添加通知渠道</button>
        <p className="form-note">{notificationPlan(dashboard.channels, settings.reportChannelIds).description}</p>
      </section>}
    </form>
    {tab==='data' && <Observations/>}
    <div hidden={tab !== 'data'} className="settings__bottom"><section className="panel settings__section"><div className="panel__header"><div><h2>数据与迁移</h2></div><Upload size={21} /></div><p>旧版保持原样。导入前可预览资产、顺序和提醒的映射结果。</p><div className="settings__buttons"><button className="button" onClick={event=>enter(event.currentTarget,()=>setImporting(true))}><Upload size={16} />导入旧版</button><button className="button" disabled={busy === 'export'} onClick={() => void download()}><Download size={16} />导出数据</button></div></section>
      {!dashboard.viewer&&<AlertApiExample channels={dashboard.channels}/>}</div>
    <section hidden={tab !== 'data'} className="settings__section"><div className="panel__header"><div><h2>运行状态</h2></div><Server size={21} /></div><div className="health-grid"><div><span>服务内存</span><strong>{health.memoryRss ? `${formatNumber(health.memoryRss / 1024 / 1024, 1)} MiB` : '—'}</strong></div><div><span>已运行</span><strong>{health.uptimeSeconds != null ? `${formatNumber(health.uptimeSeconds / 60, 0)} 分钟` : '—'}</strong></div><div><span>最近行情检查</span><strong>{dateTime(health.lastPoll?.at)}</strong></div><div><span>{schedulerStatus(health.scheduler, health.observedAt ? Date.parse(health.observedAt) : Date.now())}</span><strong>{dateTime(health.scheduler?.lastTickAt)}</strong></div></div>{health.scheduler?.error && <ErrorBox message={health.scheduler.error} />}{(health.deliveryBacklog ?? 0) > 0 && <p className="notice">有 {health.deliveryBacklog} 条通知逾期处理，请检查通知后台任务。</p>}{health.market?.some(item => item.error) && <details className="evidence"><summary>查看数据源异常</summary>{health.market.filter(item => item.error).map(item => <p key={item.id}>{dashboard.instruments.find(instrument => instrument.id === item.id)?.name || item.id}：{item.error}</p>)}</details>}</section>
    {onSignOut && tab==='data' && !dashboard.viewer && <button className="button" onClick={onSignOut}><LogOut size={16}/>退出登录</button>}
    {tab==='account'&&dashboard.viewer&&<AccountSettings viewer={dashboard.viewer} channels={dashboard.channels} onOpenChannels={()=>selectTab('channels')} onSignOut={onSignOut}/>}
    </div>
    {editable&&<footer className="settings__save">
      {tab==='ai' && connection && ('error' in connection
        ? <p className="ai-connection ai-connection--error" role="alert">{connection.error}</p>
        : <p className="ai-connection" role="status">{connection.model} {connection.cached ? '连接结果已复用' : '连接通过'}</p>)}
      <div className="settings__save-buttons">
        {tab==='ai' && <button type="button" className="button" disabled={Boolean(busy) || !settings.ai.model.trim()} onClick={()=>void testAi()}>{busy==='ai' ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>}测试连接</button>}
        <button type="submit" form={`${id}-form`} className="button button--primary" disabled={Boolean(busy)}>{busy === 'save' ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}保存设置</button>
      </div>
    </footer>}
    </div>
    </Modal>
    {channelModal && <ChannelForm channel={typeof channelModal === 'object' ? channelModal : undefined}
      initialKind={typeof channelModal === 'string' && channelModal!=='new' ? channelModal : undefined} backLabel={createReportChannel?'返回定时报告':'返回通知渠道'} onClose={() => {setChannelModal(null);setCreateReportChannel(false);}} onSaved={channel=>{
      if(createReportChannel && channel.enabled) setSettings(current=>({...current,reportChannelIds:[...new Set([...current.reportChannelIds,channel.id])]}));
      onSaved();
    }} />}
    {importing && <ImportForm backLabel="返回数据与诊断" onClose={() => setImporting(false)} onSaved={onSaved} />}
  </>;
}

