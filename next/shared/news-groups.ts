import type { NewsItem, NewsSource } from './contracts.ts';
import { newsHeadline, newsPreview } from './news-preview.ts';

// Aggregate feeds can assign different URLs to the same publisher's excerpt.
// Only collapse identical, timestamped material; similar headlines are not proof
// of the same event. Keep every record and link available in the detail view.
export function groupNewsItems(items: NewsItem[]): Map<string, NewsItem[]> {
  const groups = new Map<string, NewsItem[]>();
  const clean = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  function duplicateKeyFor(item: NewsItem) {
    const title = clean(item.title), source = clean(item.source), content = clean(item.content);
    const time = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
    return title.length >= 16 && source && content && Number.isFinite(time)
      ? `duplicate:${JSON.stringify([source, title, content, time])}` : null;
  }
  const assignedEvents = new Map<string, Set<string>>();
  for (const item of items) {
    const key = duplicateKeyFor(item);
    if (!key || !item.eventId) continue;
    const events = assignedEvents.get(key) || new Set<string>();
    events.add(item.eventId); assignedEvents.set(key, events);
  }
  for (const item of items) {
    const duplicateKey = duplicateKeyFor(item);
    const events = duplicateKey ? assignedEvents.get(duplicateKey) : undefined;
    // Analyzed material may acquire an event after collection. Attach identical
    // unassigned records only when that event is unambiguous; never merge two
    // independently assigned events or change stored event membership.
    const assigned = events?.size === 1 ? [...events][0] : undefined;
    const key = item.eventId || assigned || duplicateKey || `item:${item.id}`;
    const reports = groups.get(key) || [];
    // Prefer an existing analysis without starting another model request.
    if (item.analysis && !reports[0]?.analysis) reports.unshift(item);
    else reports.push(item);
    groups.set(key, reports);
  }
  return groups;
}

// Presentation-only bundles, not AI event assignments or archive deduplication.
// Compare every member to prevent transitive chains joining unrelated headlines.
export function bundleSimilarHeadlines(groups:Map<string,NewsItem[]>):Map<string,NewsItem[]> {
  const result=new Map<string,NewsItem[]>();
  const headlines=new Map<NewsItem,{title:string; stockTitle:string|null; stockCode?:string}>();
  for(const reports of groups.values()) for(const item of reports) {
    const title=newsHeadline(item.title,item.source).normalize('NFKC').toLowerCase().replace(/\s+/g,'');
    const label=!newsPreview(item.title,item.content,item.source)
      ? title.match(/^([\p{Script=Han}]{2,16})(?:\((\d{6}\.(?:sz|sh|ss))\))?:(?:公司(?=未|已|将|正|拟|暂))?/u) : null;
    const stockTitle=label ? label[1]+':'+title.slice(label[0].length) : null;
    headlines.set(item,{title,stockTitle,stockCode:label?.[2]});
  }
  const similar=(a:NewsItem,b:NewsItem)=>{
    if(a.eventId||b.eventId||!a.publishedAt||!b.publishedAt)return false;
    const delta=Math.abs(Date.parse(a.publishedAt)-Date.parse(b.publishedAt));
    if(!Number.isFinite(delta)||delta>12*3600000)return false;
    const first=headlines.get(a)!,second=headlines.get(b)!;
    const x=first.title,y=second.title;
    if(x===y) return x.length>=40 || (x.length>=26 && delta===0);
    const conflictingTickers=first.stockCode && second.stockCode && first.stockCode!==second.stockCode;
    if(delta<=3*3600000 && a.source===b.source && !conflictingTickers && first.stockTitle && first.stockTitle.length>=18 && first.stockTitle===second.stockTitle)return true;
    const [short,long]=x.length<y.length?[x,y]:[y,x];
    return short.length>=40 && long.startsWith(short) && !/[\d.]$/.test(short) && /^[\d.%]{1,12}$/.test(long.slice(short.length));
  };
  for(const [key,reports] of groups){
    const match=[...result].find(([,existing])=>existing.every(a=>reports.every(b=>similar(a,b))));
    if(match){result.delete(match[0]);result.set(match[0].startsWith('headline:')?match[0]:`headline:${match[0]}`,[...match[1],...reports]);}
    else result.set(key,[...reports]);
  }
  return result;
}

export function groupedNewsSources(reports: NewsItem[]): Array<NewsSource & {title?: string}> {
  const sources = new Map<string,NewsSource & {title?: string}>(reports.map(({url,source,title})=>[url,{url,source,title}]));
  for (const report of reports) for (const entry of report.otherSources ?? []) {
    if (!sources.has(entry.url)) sources.set(entry.url,entry);
  }
  return [...sources.values()];
}
