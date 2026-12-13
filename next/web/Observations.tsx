import {useEffect,useState} from 'react';
import {Download,RefreshCw,Activity} from 'lucide-react';
import {api,json,dateTime} from './api.ts';
import {configureUsage} from './usage.ts';
import {Toggle} from './components.tsx';
import {interactionLabels,interactions,type Observation} from '../shared/observation.ts';
import './observation.css';

function exportFile(data:Observation) {
  const keys=[...new Set(data.series.flatMap(row=>Object.keys(row.counters)))].sort();
  const contents=[['day',...keys],...data.series.map(row=>[row.id,...keys.map(k=>row.counters[k]??'')])]
    .map(row=>row.join(',')).join('\r\n');
  const href=URL.createObjectURL(new Blob(['\ufeff',contents],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=href;a.download='finance-'+data.series[0].id+'-'+data.series.at(-1)!.id+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
const pct=(n:number,d:number)=>d?Math.min(100,100*n/d).toFixed(1)+'%':'—';
const ms=(n?:number|null)=>n==null?'—':n>=1000?(n/1000)+' 秒':n+' ms';
const names:Record<string,string>={chart:'历史行情',dashboard:'看盘首页',discovery:'ETF 发现',qa:'问答',news:'新闻',search:'搜索',aiTask:'AI 任务',poll:'轮询',accept:'推送受理','ui.ready':'首图可用',other:'其他接口',probe:'外部探测'};
export default function Observations() {
  const [days,setDays]=useState(7);
  const [revision,change]=useState(0);
  const [data,setData]=useState<Observation|null>(null);
  const [fail,setFail]=useState('');
  const [busy,setBusy]=useState(false);
  const [metric,select]=useState('triggers');
  useEffect(()=>{
    const c=new AbortController();
    setFail('');
    api<Observation>('/observation?days='+days,{signal:c.signal}).then(v=>{if(!c.signal.aborted)setData(v);}).catch(e=>{if(!c.signal.aborted)setFail(e.message);});
    return ()=>c.abort();
  },[days,revision]);
  const d=data?.totals??{};
  const n=(k:string)=>d[k]??0;
  const snapshot=data?.snapshot;
  const values=data?.series.map(x=>x.counters[metric]??0)??[];
  const top=Math.max(1,...values);
  const last=data?.series.at(-1);
  const cards=[
    ['triggers','价格与指标触发',n('triggers'),n('screenEvents')+' 次筛选变化通知'],
    ['delivery.accepted','服务商受理',n('delivery.accepted'),n('deliveries')+' 笔正式投递 · '+n('delivery.unknown')+' 笔未知'],
    ['http','API 请求',d.http??'—','P95 ≤ '+ms(data?.latency.http?.p95)+' · '+n('http.5xx')+' 次服务错误'],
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
      <button type="button" className="button button--icon" title="导出每日计数 CSV" aria-label="导出每日计数 CSV" disabled={!data} onClick={()=>data&&exportFile(data)}><Download size={16}/></button></div>
    </header>
    {fail && <p role="alert">{fail}</p>}
    {data && <>
      <div className="observe__cards">{cards.map(([k,label,value,hint])=><button key={k} type="button" aria-pressed={metric===k} onClick={()=>select(k)}>
        <span>{label}</span><strong>{value.toLocaleString()}</strong><small>{hint}</small>
      </button>)}</div>
      <div className="observe__plot" aria-label={cards.find(c=>c[0]===metric)?.[1]+'每日变化'}>
        <div>{data.series.map((row,i)=><i key={row.id} title={row.id+' · '+values[i]} style={{height:Math.max(2,100*values[i]/top)+'%',opacity:values[i]?1:.18}}/>)}</div>
        <small>{data.series[0].id} 至 {last?.id} · 每日最高 {Math.max(...values)}</small>
      </div>
      <p className="observe__sub">{n('recordOnly')} 次仅记录 · 排除 {n('tests')} 次测试 · {n('delivery.pending')+n('delivery.sending')} 待处理 · {n('delivery.failed')} 失败 · {n('attempts')} 次投递尝试。受理仅代表服务商已接单。</p>
      <div className="observe__market"><div><strong>沪深 ETF 收盘快照</strong>
        <span>{snapshot ? snapshot.day+' · 第 '+snapshot.revision+' 版':'正在等第一份快照'}</span></div>
        {snapshot && <><b>{snapshot.venues.SSE.priced+snapshot.venues.SZSE.priced} / {snapshot.universe} 只 · 覆盖 {pct(snapshot.coverage,1)}</b>
          <small>{snapshot.adjusted} 可比价格 · {snapshot.mapped} 跟踪指数名称 · {snapshot.relative??'—'} 可比较 60 日指数表现 · {snapshot.actions} 分红折算档案通过校验</small>
          {snapshot.problems.length>0 && <small>变化通知暂缓 · {snapshot.problems.join('，')}</small>}</>}
        <small>{data.refresh?.note}{data.refresh?.phase==='loading' && !!data.refresh.expected?' · '+data.refresh.completed+' / '+data.refresh.expected:''}</small>
      </div>
      <details><summary>规则执行与 AI 用量</summary>
        <p>{n('eligible')} 次启用规则检查 · {n('evaluated')} 次新观测 · {n('duplicate')} 次重复观测 · {n('missingQuote')} 次缺报价 · {n('missingHistory')} 次缺日线 · {n('budgetStops')} 次达每日上限。</p>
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
