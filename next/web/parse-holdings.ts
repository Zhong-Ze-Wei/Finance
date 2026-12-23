import type { FundListing } from '../shared/fund.ts';
import type { Instrument } from '../shared/contracts.ts';
import type { BalanceInput } from '../shared/holding-import.ts';
import { canRecordHolding } from '../shared/holding.ts';

export interface Capture {
  query:string;
  name?:string;
  input:BalanceInput['input'];
  value:string;
  costType?:BalanceInput['costType'];
  cost?:string;
  category?:'fund'|'security';
  day?:string;
  note?:string;
}
export interface Catalogue {funds:FundListing[]|null;securities:Instrument[]}
export type Picked={kind:'fund';code:string;name:string} | {kind:'security';code:string;name:string;instrument:Instrument};

function tidy(value:string) {
  return value.normalize('NFKC').trim().replace(/[−–—﹣]/g,'-');
}
function textKey(s:string) { return tidy(s).toUpperCase().replace(/[\s·()（）]/g,''); }
function fundKey(s:string) {
  return textKey(s).replace(/^交银施罗德/,'交银').replace(/发起式|发起/g,'').replace(/QDII|LOF/g,'');
}
export function amountText(value:string) {
  const s=tidy(value).replace(/^[¥￥]/,'').replace(/(?:元|份|股)$/,'').trim().replace(/^([+-]?)\./,'$10.');
  return (/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) ? s.replace(/,/g,'').replace(/^\+/,'') : s;
}
type Column='query'|'name'|'value'|'amount'|'total'|'unit'|'profit'|'day'|'other';
function column(label:string):Column {
  const s=textKey(label).replace(/\[?(人民币|CNY|元|份|股)\]?$/,'').replace(/[_-]/g,'');
  if(/^(?:基金|证券|股票|资产)?代码$|^SYMBOL$|^TICKER$/.test(s))return 'query';
  if(/^(?:基金|证券|股票|资产|标的)?(?:名称|简称)$|^标的$|^NAME$/.test(s))return 'name';
  if(/^(?:持有|持仓|持股|股票|基金|当前|证券|实际)?(?:份额|数量|股数)$|^(?:SHARES|UNITS|QUANTITY|QTY)$/.test(s))return 'value';
  if(/^(?:持有|持仓|当前|参考|最新)?(?:市值|金额)$|^AMOUNT$/.test(s))return 'amount';
  if(/^(持仓|持有|浮动|累计持有)(收益|盈亏)(额)?$|^PROFIT$/.test(s))return 'profit';
  if(/^(?:平均成本|成本均价|持仓均价|单位成本|每份成本|平均成本价|成本价|持仓成本价|均价|COSTPRICE|AVERAGECOST)$/.test(s))return 'unit';
  if(/^(持仓总成本|持有成本|总成本|持仓成本|成本金额|TOTALCOST)$/.test(s))return 'total';
  if(/^(?:净值日期|净值日|NAVDATE)$/.test(s))return 'day';
  return 'other';
}

function navDay(s:string) {
  if(!s)return undefined;
  const parts=s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  return parts?parts[1]+'-'+parts[2].padStart(2,'0')+'-'+parts[3].padStart(2,'0'):s;
}
export function tableCaptures(sheet:unknown[][]):Capture[] {
  if(sheet.length>500 || sheet.some(r=>r.length>100))throw new Error('请选择较小的表格，一次核对不超过 40 笔。');
  const grid=sheet.map(row=>Array.from(row,x=>x==null?'':x instanceof Date && Number.isFinite(x.getTime())?x.toISOString().slice(0,10):tidy(String(x)))).filter(row=>row.some(Boolean));
  const start=grid.slice(0,10).findIndex(row=>{
    const keys=row.map(column);
    return (keys.includes('query') || keys.includes('name')) && (keys.includes('value') || keys.includes('amount'));
  });
  if(start===-1)throw new Error('请保留表头，例如「基金代码、持有金额、持有收益」或「证券代码、数量、成本价」。');
  const labels=grid[start], keys=labels.map(column);
  const category=labels.some(v=>/^基金/.test(v)) ? 'fund' : labels.some(v=>/^(证券|股票)/.test(v))?'security':undefined;
  if(new Set(keys.filter(k=>k!=='other')).size!==keys.filter(k=>k!=='other').length)
    throw new Error('表格里有重名或重复含义的列，请只保留一列。');
  return grid.slice(start+1).filter(row=>!row.some(cell=>/^(合计|总计|小计)$/.test(cell))).map(row=>{
    const cell=(name:Column)=>row[keys.indexOf(name)]??'';
    let code=cell('query');
    if(category==='fund' && /^\d{1,5}$/.test(code))code=code.padStart(6,'0');
    const units=cell('value');
    const input=units || !cell('amount')?'units':'amount';
    const costType=cell('total')?'total':cell('unit')?'unit':input==='amount' && cell('profit')?'profit':undefined;
    const value=amountText(units||cell('amount'));
    const query=code||cell('name');
    if(row.slice(labels.length).some(Boolean))throw new Error('有行比表头多出列。金额如有千分位逗号，请用引号包裹或去掉逗号。');
    const note=row.some(x=>x.startsWith('='))?'含公式，请确认数值。':undefined;
    return {query,name:cell('name'),category,input,value,costType,cost:costType?amountText(cell(costType)):undefined,day:input==='amount'?navDay(cell('day')):undefined,note};
  });
}
function splitRow(text:string,sep:string) {
  const cells:string[]=[];
  let part='',quoted=false;
  for(let i=0;i<text.length;i++) {
    if(text[i]==='"') {
      if(quoted && text[i+1]==='"'){part+='"';i++;}
      else quoted=!quoted;
    } else if(text[i]===sep && !quoted){cells.push(part);part='';}
    else part+=text[i];
  }
  if(quoted)throw new Error('表格引号没有闭合，请检查格式。');
  return [...cells,part];
}

export function readText(text:string):Capture[] {
  if(text.length>100_000)throw new Error('文字过长，请分批粘贴。');
  const lines=text.replace(/^\uFEFF/,'').split(/\r\n?|\n/).map(s=>s.normalize('NFKC').trimEnd()).filter(s=>s.trim());
  const header=lines.slice(0,10).find(l=>/代码|名称|标的|symbol|ticker|name/i.test(l));
  if(header) {
    const sep=['\t',',',';','|'].find(v=>header.includes(v));
    return tableCaptures(lines.map(l=>sep?splitRow(l,sep):l.trim().split(/\s+/)));
  }
  return lines.map(raw=>{
    // A comma immediately after the identifier separates fields, even
    // when the next value happens to be three digits long.
    const line=tidy(raw).replace(/^([^,;\s]+)[,;]/,'$1 ').replace(/(\d),(?=\d{3}(?:\D|$))/g,'$1').replace(/[;,，、]/g,' ').trim();
    const query=line.match(/^(.+?)(?=\s+|(?:持有金额|当前市值|数量|份额|金额|持有|市值)[:\s]*[+-]?\d)/u)?.[1]??line;
    const rest=line.slice(query.length).trim();
    const match=rest.match(/^(?:(持有金额|当前市值|数量|份额|持仓|金额|持有|市值)\s*:?\s*)?[¥￥]?([+-]?[\d.]+)\s*(元|股|份)?(?:\s*(持有收益|持有盈亏|浮动盈亏|盈亏|收益|成本价|均价|总成本|单位成本|成本)?\s*:?\s*([+-]?[\d.]+)元?)?$/);
    if(!match)return {query,input:'units',value:'',note:'请核对标的和数字，或改用有表头的格式。'};
    const [,label,value,unit,basis,cost]=match;
    const input=unit==='元' || /金额|市值/.test(label??'') || /收益|盈亏/.test(basis??'')?'amount':'units';
    const costType=cost ? /盈亏|收益/.test(basis??'')?'profit':basis==='总成本'?'total':'unit' : undefined;
    return {query,input,value:amountText(value),costType,cost:cost?amountText(cost):undefined,
      note:(!unit && !label && !basis) || (cost && !basis)?'请确认数字代表的字段。':undefined};
  });
}

export function lookup(catalogue:Catalogue, prior:Instrument[]) {
  const securities=new Map([...catalogue.securities,...prior].filter(i=>i.priceSource!=='demo' && canRecordHolding(i)).map(i=>[i.id,i]));
  const listings=(catalogue.funds??[]).map(([code,name])=>({key:fundKey(name),pick:{code,name,kind:'fund' as const}}));
  const market=Array.from(securities.values(),instrument=>({
    names:[instrument.name,instrument.symbol,instrument.priceId,instrument.ohlcId??'',instrument.symbol.split(':').at(-1)??'',
      ...(instrument.market==='crypto' && instrument.currency==='USDT'?[instrument.priceId.split('-')[0]]:[])].map(textKey).filter(Boolean),
    pick:{kind:'security' as const,code:instrument.id,name:instrument.name,instrument},
  }));
  return (query:string,category?:Capture['category'])=>{
    const key=textKey(query).replace(/\.{2,}$|…+$/,'');
    const exact:Picked[]=[], others:Picked[]=[];
    if(key.length>=2) {
      const f=fundKey(key);
      if(category!=='security')for(const {key:label,pick} of listings) {
        if(key===pick.code || (f===label && !/…|\.{2}/.test(query)))exact.push(pick);
        else if(others.length<12 && ((f.length>1 && label.includes(f)) || pick.code.startsWith(key)))others.push(pick);
      }
      if(category!=='fund')for(const {names,pick} of market) {
        if(names.includes(key))exact.push(pick);
        else if(others.length<16 && names.some(name=>name.includes(key)))others.push(pick);
      }
    }
    // Truncated labels and spelling differences can suggest a shortlist but
    // cannot select an investment or its share class, even for a single hit.
    if(!exact.length && !others.length && category!=='security' && /[\u4e00-\u9fff]/.test(key)){
      const f=fundKey(key);
      for(let n=Math.min(f.length-1,15);n>=4 && !others.length;n--) {
        const prefix=f.slice(0,n);
        for(const item of listings) {
          if(item.key.startsWith(prefix))others.push(item.pick);
          if(others.length>=12)break;
        }
      }
    }
    return {match:exact.length===1?exact[0]:undefined,options:[...exact,...others]};
  };
}
