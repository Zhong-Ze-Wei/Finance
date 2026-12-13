import type { Node, Parent } from 'unist';
import type { ResearchAnswer, ResearchArticleChart, ResearchExternalSource, ResearchSource } from '../shared/research.ts';

export const researchReferencePrefix = '#research-ref-';
type Segment = {text:string; label?:string};

export function researchReferenceSegments(value:string, labels:ReadonlySet<string>): Segment[] {
  const segments:Segment[]=[];
  const reference=/【\s*(日线(?:\s*[0-9０-９]{1,2})?|(?:新闻|联网)\s*[0-9０-９]{1,2})\s*】|\[\s*(日线(?:\s*[0-9０-９]{1,2})?|(?:新闻|联网)\s*[0-9０-９]{1,2})\s*\]/gu;
  let offset=0;
  for (const match of value.matchAll(reference)) {
    const label=(match[1] ?? match[2]).normalize('NFKC').replace(/\s/g,'');
    if (!labels.has(label)) continue;
    if (match.index>offset) segments.push({text:value.slice(offset,match.index)});
    segments.push({text:match[0],label});
    offset=match.index+match[0].length;
  }
  if (offset<value.length) segments.push({text:value.slice(offset)});
  return segments;
}

export function researchReferencePlugin(labels:ReadonlySet<string>) {
  return () => (tree:Node) => {
    function visit(node:Node) {
      if (!('children' in node) || node.type==='link' || node.type==='linkReference') return;
      const parent=node as Parent;
      parent.children=parent.children.flatMap(child=>{
        if (child.type!=='text' || !('value' in child) || typeof child.value!=='string') {
          visit(child);
          return [child];
        }
        return researchReferenceSegments(child.value,labels).map(segment=>segment.label
          ? {type:'link',url:researchReferencePrefix+encodeURIComponent(segment.label),children:[{type:'text',value:segment.text}]}
          : {type:'text',value:segment.text});
      });
    }
    visit(tree);
  };
}

export type ResearchEvidence =
  | {kind:'chart'; label:'日线'; chart:NonNullable<ResearchAnswer['chart']>}
  | {kind:'news'; label:string; source:ResearchSource; reportChart?:ResearchArticleChart}
  | {kind:'external'; label:string; source:ResearchExternalSource};

export function externalSourceUrl(value?:string): URL|undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if ((url.protocol==='https:' || url.protocol==='http:') && !url.username && !url.password) return url;
  } catch { /* An incomplete receipt can still display its title. */ }
}

export function publicationSnapshot(answer:ResearchAnswer, source:ResearchSource): ResearchArticleChart|undefined {
  if (!source.articleId) return;
  const saved = answer.articleCharts?.find(chart=>chart.articleId===source.articleId);
  if (saved) return saved;
  const chart = answer.chart;
  // Older single-article answers put the selected article first and stored its comparison on the main chart.
  if (!chart?.publication || !chart.candles?.length
    || source.articleId!==(chart.publicationArticleId ?? answer.news[0]?.articleId)) return;
  return {
    label:'日线',newsLabel:source.label,articleId:source.articleId,title:source.title,
    status:'available',source:chart.source,candles:chart.candles,comparison:chart.publication,
  };
}

export function orderResearchSources(answer:ResearchAnswer, referenceLabels:readonly string[]) {
  const charts = new Map(answer.articleCharts?.map(chart=>[chart.articleId,chart]));
  const all: ResearchEvidence[] = [
    ...(answer.chart ? [{kind:'chart',label:'日线',chart:answer.chart} as const] : []),
    ...answer.news.map(source=>({kind:'news',label:source.label,source,reportChart:source.articleId ? charts.get(source.articleId) : undefined} as const)),
    ...answer.external.map(source=>({kind:'external',label:source.label,source} as const)),
  ];
  const byLabel = new Map(all.map(item=>[item.label,item]));
  for (const item of all) if (item.kind==='news' && item.reportChart) byLabel.set(item.reportChart.label,item);
  const cited = [...new Set(referenceLabels.flatMap(label=>{
    const item = byLabel.get(label);
    return item ? [item] : [];
  }))];
  const nativeSource = answer.searchProvider==='aiping' ? all.find(item=>item.kind==='external' && item.source.url) : undefined;
  const first = cited.length ? [...new Set([...cited,...(nativeSource ? [nativeSource] : [])])] : (['news','external','chart'] as const).flatMap(kind=>{
    const item=all.find(source=>source.kind===kind);
    return item ? [item] : [];
  });
  const remaining = all.filter(item=>!first.includes(item));
  return {first,remaining,total:all.length,cited:cited.length>0};
}
