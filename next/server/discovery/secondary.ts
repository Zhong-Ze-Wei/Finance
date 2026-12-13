import { goodDay,symbolFor,readPublicData,validDay,type Daily,type History,type MarketLoadOptions,cnKey } from './sources.ts';
import type { Packet } from './feed.ts';

type DailyRow={row:Daily; reference:number};
// This feed rounded historical ETF prices to 2 decimals in parts of 2020.
// Use the verified period only. Reference changes adjust backwards, never
// create actual dividends or split events from the change in the reference.
export function parseSecondary(input:string,ids:string[],day:string,from='2021-01-01',now=new Date()) {
  const raw=JSON.parse(input);
  if(!Array.isArray(raw)) throw new Error('备用行情格式变化');
  const result=new Map<string,Packet>();
  for(const item of raw) {
    if(item.status!==0 || !/^cn_\d{6}$/.test(item.code) || !Array.isArray(item.hq)) continue;
    const id=symbolFor(item.code.slice(3));
    if(!ids.includes(id) || result.has(id)) continue;
    const pairs:DailyRow[]=[];
    let last='',rejected=0;
    for(const arr of item.hq.slice().reverse()) {
      if(!Array.isArray(arr)) continue;
      const [date,o,c,diff,,l,h,v,a]=arr;
      if(date<from || date>day) continue;
      const row:Daily={day:date,open:+o,close:+c,high:+h,low:+l,volume:100*+v,amount:10000*+a};
      const reference=+(+c-Number(diff)).toFixed(5);
      if(!goodDay(row) || !(reference>0)) {rejected++;continue;}
      if(last>=date) throw new Error('备用行情日期错序');
      pairs.push({row,reference}); last=date;
    }
    if(!pairs.length) continue;
    let factor=1;
    const adjusted:Daily[]=[];
    for(let i=pairs.length-1;i>=0;i--) {
      const {row,reference}=pairs[i];
      const scale=(n:number)=>+(n*factor).toFixed(6);
      if(!(factor>0 && factor<1000))break;
      adjusted.push({...row,open:scale(row.open),high:scale(row.high),low:scale(row.low),close:scale(row.close)});
      if(i) {
        const prior=pairs[i-1].row.close;
        if(Math.abs(reference-prior)>.00051) {
          const ratio=reference/prior;
          if(!Number.isFinite(ratio) || ratio<.02 || ratio>50) break;
          factor*=ratio;
        }
      }
    }
    const entry=(rows:Daily[])=>({received:now.toISOString(),value:{name:id,rows,rejected,total:item.hq.length,source:'sohu'} as History});
    result.set(id,{id,history:entry(pairs.map(x=>x.row)),adjusted:entry(adjusted.reverse())});
  }
  return result;
}
export async function secondaryBatch(ids:string[],day:string,options:MarketLoadOptions={},from='2021-01-01') {
  if(!ids.length || ids.length>3 || !validDay(day) || !validDay(from) || from<'2021-01-01') throw new Error('备用日期参数无效');
  const keys=ids.map(id=>{cnKey(id);return 'cn_'+id.slice(2);});
  const url='https://q.stock.sohu.com/hisHq?code='+keys.join(',')+'&start='+from.replaceAll('-','')+'&end='+day.replaceAll('-','')+'&stat=0&order=D&period=d&rt=json';
  const data=await readPublicData(url,'https://q.stock.sohu.com/',options);
  return parseSecondary(new TextDecoder('gbk').decode(data),ids,day,from,options.now);
}
