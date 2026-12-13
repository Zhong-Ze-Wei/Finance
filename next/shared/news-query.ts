import type {NewsItem} from './contracts.ts';
export type NewsSort = 'newest' | 'oldest' | 'importance';
export type NewsImpact = 'all' | 'strong' | 'unreviewed';
export function newsMatcher(options:{instrumentId?:string;topicIds?:string[];search:string;sentiment:string;fromDate:string;toDate:string;impact:NewsImpact;sort:NewsSort;timezone:string}) {
 const format=new Intl.DateTimeFormat('en-CA',{timeZone:options.timezone,year:'numeric',month:'2-digit',day:'2-digit'});
 const day=(item:NewsItem)=>{const at=new Date(item.publishedAt||item.receivedAt);if(!Number.isFinite(at.getTime()))return '';const parts=format.formatToParts(at);return ['year','month','day'].map(t=>parts.find(p=>p.type===t)?.value).join('-');};
 const search=options.search.trim().toLocaleLowerCase();
 return (item:NewsItem)=>{
  const date=options.fromDate||options.toDate?day(item):'';
  return (options.topicIds ? item.topicIds?.some(id=>options.topicIds!.includes(id)) : item.instrumentIds.includes(options.instrumentId??''))
   && (options.sentiment==='all'||item.analysis?.sentiment===options.sentiment)
   && (!search||`${item.title} ${item.analysis?.title||''} ${item.source}`.toLocaleLowerCase().includes(search))
   && (!options.fromDate||!!date&&date>=options.fromDate)&&(!options.toDate||!!date&&date<=options.toDate)
   && (options.impact==='all'||(options.impact==='unreviewed'?!item.analysis:!!item.analysis&&item.analysis.intensity>=3));
 };
}
export type NewsQueryOptions = Parameters<typeof newsMatcher>[0];
export function filterNews(items:NewsItem[],options:NewsQueryOptions) { return items.filter(newsMatcher(options)).sort((a,b)=>compareNews(a,b,options.sort)); }
export function newsTime(item:NewsItem) { return Date.parse(item.publishedAt||item.receivedAt)||0; }
export function newsImportance(item:NewsItem) { return item.analysis?(item.analysis.importance+(item.analysis.score2??item.analysis.importance))/2:-1; }
export function compareNews(a:NewsItem,b:NewsItem,sort:NewsSort) {
 const time=newsTime;
 const importance=newsImportance;
 return (sort==='importance'?importance(b)-importance(a):0)||(sort==='oldest'?time(a)-time(b):time(b)-time(a))||(a.id<b.id?-1:a.id>b.id?1:0);
}
