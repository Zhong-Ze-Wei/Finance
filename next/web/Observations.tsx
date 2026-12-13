import {useEffect,useState} from 'react';
import {Download,FileText,RefreshCw,Activity} from 'lucide-react';
import {api,json,dateTime} from './api.ts';
import {configureUsage} from './usage.ts';
import {Toggle} from './components.tsx';
import {interactionLabels,interactions,type Observation} from '../shared/observation.ts';
import './observation.css';

function saveFile(data:Observation,contents:string,ext:'csv'|'txt') {
  const href=URL.createObjectURL(new Blob(['\ufeff',contents],{type:(ext==='csv'?'text/csv':'text/plain')+';charset=utf-8'}));
  const a=document.createElement('a');a.href=href;a.download='finance-'+data.series[0].id+'-'+data.series.at(-1)!.id+'.'+ext;a.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
function exportFile(data:Observation) {
  const keys=[...new Set(data.series.flatMap(row=>Object.keys(row.counters)))].filter(k=>/^[A-Za-z][A-Za-z0-9._-]*$/.test(k)).sort();
  const names=Object.keys(data.latency).filter(k=>/^[A-Za-z][A-Za-z0-9._-]*$/.test(k)).sort();
  const contents=[['day',...keys,...names.map(k=>k+'.p95_max_ms')],...data.series.map(row=>[
    row.id,...keys.map(k=>row.counters[k]??''),...names.map(k=>row.p95?.[k]===null?'>300000':row.p95?.[k]??'')
  ])].map(row=>row.join(',')).join('\r\n');
  saveFile(data,contents,'csv');
}
function latestRules(data:Observation) {
  const r=data.rules;
  if(!r)return [];
  const statuses=[[r.outside,'未达到条件'],[r.waitingReset,'等待再次穿越'],[r.step,'等待达到步长'],[r.cooldown,'上次处于冷却期'],
    [r.completed,'一次性提醒已完成'],[r.triggered,'上次已触发'],[r.unobserved,'暂无有效判断']] as const;
  return [
    '当前启用 '+r.enabled+' 条规则，覆盖 '+r.targets+' 个关注项。'+r.email+' 条关联正式邮件，'+r.recordOnly+' 条仅记录。',
    ...(r.enabled?['最近有效判断 · '+statuses.filter(([n])=>n).map(([n,label])=>n+' 条'+label).join('，')+'。']:[]),
    ...(r.olderQuotes?['有 '+r.olderQuotes+' 个标的返回更早的报价，已保留原报价。']:[]),
    ...(r.blocked?['当前有 '+r.blocked+' 条规则因报价问题暂停判断。']:[]),
    '最近轮询 '+(r.pollAt?dateTime(r.pollAt):'暂无')+' · 调度心跳 '+(r.heartbeatAt?dateTime(r.heartbeatAt):'暂无')+' · 计划间隔 '+r.pollSeconds+' 秒。',
  ];
}
function ruleCoverage(data:Observation) {
  const n=(k:string)=>data.totals[k]??0;
  return [
    '本期 '+n('eligible')+' 次启用规则检查，'+n('evaluated')+' 次新观测，'+n('duplicate')+' 次重复或倒序，'+n('budgetStops')+' 次达到每日上限。',
    '等待数据的检查中，报价不可用 '+(n('missingQuote')+n('invalidQuote'))+' 次，报价过期 '+n('staleQuote')+' 次，缺日线 '+n('missingHistory')+' 次，指标未就绪 '+n('missingFactor')+' 次，缺持仓或成本 '+(n('missingHolding')+n('missingCost'))+' 次。',
  ];
}
function screenSummary(data:Observation) {
  const n=(k:string)=>data.totals['screen.'+k]??0;
  const x=data.screens;
  return [
    ...(x?['已保存 '+x.saved+' 套，启用 '+x.active+' 套。其中 '+x.current+' 套已跟上最新快照，'+x.waiting+' 套等待数据，'+x.blocked+' 套需要重新确认渠道。']:[]),
    '首屏试算 '+n('previews')+' 次，零命中 '+n('empty')+' 次。累计候选中资料不足占 '+pct(n('unknown'),n('eligible'))+'，含重复试算。',
    '本期发生变化的记录 '+n('changed')+' 份，已手动复核 '+n('reviewed')+' 份。',
    n('due7d')?'七日内复核率 '+pct(n('reviewed7d'),n('due7d'))+'。本期满七天的 '+n('due7d')+' 份变化记录中，'+n('reviewed7d')+' 份按时复核。':'本期没有满七天的变化记录，暂不计算七日复核率。',
  ];
}
function exportSummary(data:Observation) {
  const n=(key:string)=>data.totals[key]??0;
  const ship=data.snapshot;
  const lines=[
    '持仓观察 · '+data.series[0].id+' 至 '+data.series.at(-1)!.id+'（上海时间）',
    '统计截至 '+dateTime(data.through)+'，运行计数始于 '+(data.first??'尚无记录')+'。',
    '',
    '提醒与投递',
    ...latestRules(data),...ruleCoverage(data),
    '触发 '+n('triggers')+' 次，筛选变化通知 '+n('screenEvents')+' 次，仅记录 '+n('recordOnly')+' 次。测试 '+n('tests')+' 次已排除。',
    '正式投递 '+n('deliveries')+' 笔，服务商受理 '+n('delivery.accepted')+' 笔，失败 '+n('delivery.failed')+' 笔，状态未知 '+n('delivery.unknown')+' 笔，待处理 '+(n('delivery.pending')+n('delivery.sending'))+' 笔。受理不代表已送达。',
    '',
    '市场与筛选',
    ...(ship?['最近市场日 '+ship.day+'，覆盖 '+(ship.venues.SSE.priced+ship.venues.SZSE.priced)+' / '+ship.universe+' 只，'+(ship.complete?'已核对':'部分数据待补')+'。']:[]),
    '市场核对 '+n('market.checks')+' 次，失败 '+n('market.error')+' 次。行情检查 '+n('quoteChecks')+' 次，不可用 '+n('quoteBlocked')+' 次。',
    ...screenSummary(data),
    '筛选记录 '+n('screen.runs')+' 份，新入选 '+n('screen.entered')+' 项，退出 '+n('screen.left')+' 项，更换代表 '+n('screen.replaced')+' 项，资料不足保留 '+n('screen.held')+' 项。',
    '',
    '内容和服务',
    '新闻 '+n('news')+' 条，分析完成 '+n('news.analyzed')+' 条。AI 任务 '+n('ai')+' 个，成功 '+n('ai.succeeded')+' 个，缓存命中 '+n('ai.cache')+' 次，已计量 '+n('ai.tokens')+' tokens。',
    'API 请求 '+n('http')+' 次，服务错误 '+n('http.5xx')+' 次，中断 '+n('http.abort')+' 次。',
    ...Object.entries(data.latency).filter(([k])=>names[k]).map(([k,h])=>names[k]+' · '+h.samples+' 个样本，P95 上界 '+ms(h.p95)+'。'),
    ...(data.ui?['','交互次数（按操作计数）',...interactions.map(k=>interactionLabels[k]+' '+n('ui.'+k)+' 次')]:[]),
  ];
  saveFile(data,lines.join('\r\n'),'txt');
}
const pct=(n:number,d:number)=>d?Math.min(100,100*n/d).toFixed(1)+'%':'—';
const ms=(n?:number|null)=>n===null?'超过 5 分钟':n===undefined?'—':n>=1000?(n/1000)+' 秒':n+' ms';
const names:Record<string,string>={chart:'历史行情',interval:'区间复盘',refresh:'市场核对',dashboard:'看盘首页',discovery:'ETF 发现',qa:'问答',news:'新闻',search:'搜索',aiTask:'AI 任务',poll:'轮询',accept:'推送受理','ui.ready':'首图可用',other:'其他接口',probe:'外部探测'};
export default function Observations() {
  const [days,setDays]=useState(7);
  const [revision,change]=useState(0);
  const [data,setData]=useState<Observation|null>(null);
  const [fail,setFail]=useState('');
  const [busy,setBusy]=useState(false);
  const [metric,select]=useState('http');
  useEffect(()=>{
    const c=new AbortController();
    setFail('');
    api<Observation>('/observation?days='+days,{signal:c.signal}).then(v=>{if(!c.signal.aborted)setData(v);}).catch(e=>{if(!c.signal.aborted)setFail(e.message);});
    return ()=>c.abort();
  },[days,revision]);
  const lastRules=data?latestRules(data):[];
  const d=data?.totals??{};
  const n=(k:string)=>d[k]??0;
  const snapshot=data?.snapshot;
  const values=data?.series.map(x=>x.counters[metric]??0)??[];
  const peak=Math.max(0,...values),top=Math.max(1,peak);
  const last=data?.series.at(-1);
  const cards=[
    ['triggers','价格与指标触发',n('triggers'),n('screenEvents')+' 次筛选变化通知'],
    ['delivery.accepted','服务商受理',n('delivery.accepted'),n('deliveries')+' 笔正式投递 · '+n('delivery.unknown')+' 笔未知'],
    ['http','API 请求',d.http??'—',(data?.latency.http?.samples?'P95 上界 '+ms(data.latency.http.p95)+' · ':'')+n('http.5xx')+' 次服务错误'],
    ['quoteChecks','行情检查',d.quoteChecks??'—',n('quoteBlocked')+' 次报价不可用'],
    ['ai','AI 任务',n('ai'),n('ai.succeeded')+' 成功 · '+n('ai.cache')+' 次缓存命中'],
    ['news','新闻入库',n('news'),n('news.analyzed')+' 已分析 · '+n('news.failed')+' 失败'],
  ] as const;
  async function preference(enabled:boolean) {
    setBusy(true);
    try {
      await api('/observation/preference',json({enabled},'PUT'));
      configureUsage(enabled);setData(d=>d&&{...d,ui:enabled});
    }catch(e){setFail((e as Error).message);}
    finally{setBusy(false);}
  }
  return <section className="settings__section observe">
    <header><div><h2><Activity size={19}/>运行与使用</h2><small>上海时间 · {data?dateTime(data.through):'读取中'}</small></div>
      <div className="observe__tools"><div className="segmented segmented--small" aria-label="统计范围" role="group">
        {[1,7,30,90].map(k=><button type="button" aria-pressed={k===days} className={k===days?'is-active':''} key={k} onClick={()=>{if(days!==k){setDays(k);setData(null);}}}>{k===1?'今天':k+' 天'}</button>)}
      </div><button type="button" className="button button--icon" aria-label="刷新统计" onClick={()=>change(n=>n+1)}><RefreshCw size={16}/></button>
      <button type="button" className="button button--icon" title="下载运行摘要" aria-label="下载运行摘要" disabled={!data} onClick={()=>data&&exportSummary(data)}><FileText size={16}/></button>
      <button type="button" className="button button--icon" title="导出每日计数 CSV" aria-label="导出每日计数 CSV" disabled={!data} onClick={()=>data&&exportFile(data)}><Download size={16}/></button></div>
    </header>
    {fail && <p role="alert">{fail}</p>}
    {data && <>
      <div className="observe__cards">{cards.map(([k,label,value,hint])=><button key={k} type="button" aria-pressed={metric===k} onClick={()=>select(k)}>
        <span>{label}</span><strong>{value.toLocaleString()}</strong><small>{hint}</small>
      </button>)}</div>
      <div className="observe__plot" aria-label={cards.find(c=>c[0]===metric)?.[1]+'每日变化'}>
        {peak>0&&<div>{data.series.map((row,i)=><i key={row.id} title={row.id+' · '+values[i]} style={{height:Math.max(2,100*values[i]/top)+'%',opacity:values[i]?1:.18}}/>)}</div>}
        <small>{data.series[0].id} 至 {last?.id} · {cards.find(c=>c[0]===metric)?.[1]} · {peak>0?'单日最高 '+peak+' 次，出现在 '+data.series[values.indexOf(peak)].id:'本段暂无计数'}</small>
      </div>
      <p className="observe__sub">{n('recordOnly')} 次仅记录 · 排除 {n('tests')} 次测试 · {n('delivery.pending')+n('delivery.sending')} 待处理 · {n('delivery.failed')} 失败 · {n('attempts')} 次投递尝试。受理仅代表服务商已接单。</p>
      {!!data.rules?.enabled && <div className="observe__rule" aria-label="启用规则的最近判断">
        <strong>{lastRules[1]}</strong>
        <small>{lastRules[0]}</small>
        {(!!data.rules.blocked||!!data.rules.olderQuotes) && <small>{lastRules.slice(2,-1).join(' ')}</small>}
      </div>}
      <div className="observe__market"><div><strong>沪深 ETF 收盘快照</strong>
        <span>{snapshot ? snapshot.day+' · 第 '+snapshot.revision+' 版':'正在等第一份快照'}</span></div>
        {snapshot && <><b>{snapshot.venues.SSE.priced+snapshot.venues.SZSE.priced} / {snapshot.universe} 只 · 覆盖 {pct(snapshot.coverage,1)}</b>
          <small>{snapshot.adjusted} 可比价格 · {snapshot.mapped} 跟踪指数名称 · {snapshot.relative??'—'} 可比较 60 日指数表现 · {snapshot.actions} 分红折算档案通过校验</small>
          {snapshot.problems.length>0 && <small>变化通知暂缓 · {snapshot.problems.join('，')}</small>}</>}
        <small>{data.refresh?.note}{data.refresh?.phase==='loading' && !!data.refresh.expected?' · '+data.refresh.completed+' / '+data.refresh.expected:''}</small>
      </div>
      <details><summary>市场核对与筛选变化</summary>
        {screenSummary(data).map(line=><p key={line}>{line}</p>)}
        <p>共核对 {n('market.checks')} 次，完成 {n('market.ready')} 次，部分完成 {n('market.partial')} 次，失败 {n('market.error')} 次。</p>
        <p>筛选记录 {n('screen.runs')} 份，含首次记录 {n('screen.baselines')} 份、同日修订 {n('screen.corrections')} 份。按订阅汇总，同一交易日取最新版本。</p>
        <p>新入选 {n('screen.entered')} 项 · 退出 {n('screen.left')} 项 · 更换代表 {n('screen.replaced')} 项 · 持续入选 {n('screen.retained')} 项 · 恢复可比 {n('screen.restored')} 项 · 离开目录 {n('screen.unlisted')} 项 · 缺数保留 {n('screen.held')} 项。</p>
      </details>
      <details><summary>规则执行与 AI 用量</summary>
        {!data.rules?.enabled && data.rules && <p>{lastRules[0]}</p>}
        {data.rules && <p>{lastRules.at(-1)}</p>}
        {ruleCoverage(data).map(line=><p key={line}>{line}</p>)}
        <p>模型返回用量的任务 {n('ai.metered')} 个，共 {n('ai.tokens').toLocaleString()} tokens。查询工具调用 {n('ai.search')} 次，失败 {n('ai.failed')} 个，结果未知 {n('ai.unknown')} 个。</p>
      </details>
      <details><summary>接口耗时与可靠性</summary>
        <p>服务错误率 {pct(n('http.5xx'),n('http')-n('http.abort'))} · 客户端错误 {n('http.4xx')} 次 · 中断 {n('http.abort')} 次。按耗时分桶显示百分位上界。</p>
        {Object.entries(data.latency).filter(([k])=>names[k]).map(([key,h])=><div className="observe__kv" key={key}><strong>{names[key]} · {h.samples}</strong><span>P50 {ms(h.p50)}　P95 {ms(h.p95)}　P99 {ms(h.p99)}</span></div>)}
      </details>
      <div className="observe__permission"><div><strong>记录本工作区的交互计数</strong><small>只记操作类型与耗时，保留 90 天。无第三方追踪，随时可关闭。</small></div><Toggle checked={data.ui} onChange={v=>{if(!busy)void preference(v);}} label="记录交互计数"/></div>
      {data.ui && <details><summary>操作次数</summary>{interactions.map(k=><div className="observe__kv" key={k}><span>{interactionLabels[k]}</span><strong>{n('ui.'+k)}</strong></div>)}</details>}
      <small>运行计数从 {data.first??'启用后'} 起可用。历史回执按事件发生日统计。未采集的日期不代表服务没有活动。</small>
    </>}
  </section>;
}
