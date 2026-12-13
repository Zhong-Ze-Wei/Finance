import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type Markdown from 'react-markdown';
import { researchReferencePlugin, researchReferencePrefix, researchReferenceSegments } from './research-references.ts';
import { focusResearchCitation, matchingResearchCitations } from './research-citation-focus.ts';

export type ReportCitation = {title:string} & ({url:string} | {onOpen:(trigger:HTMLButtonElement)=>void});
const citationContext=createContext<ReadonlyMap<string,ReportCitation>|undefined>(undefined);

function ResearchLink({href,children}: {href?:string;children?:ReactNode}) {
  const citations=useContext(citationContext);
  if (!href?.startsWith(researchReferencePrefix)) return <>{children}</>;
  let label:string;
  try {label=decodeURIComponent(href.slice(researchReferencePrefix.length));}
  catch {return <>{children}</>;}
  const citation=citations?.get(label);
  if (!citation) return <>{children}</>;
  const name=`${label} · ${citation.title}`;
  return 'url' in citation
    ? <a className="research-reference" data-research-reference={label} href={citation.url} target="_blank" rel="noreferrer" aria-label={name} title={citation.title}>{label}</a>
    : <button className="research-reference" data-research-reference={label} type="button" aria-haspopup="dialog" aria-label={name} title={citation.title} onClick={event=>citation.onOpen(event.currentTarget)}>{label}</button>;
}
const researchComponents={a:ResearchLink,img:()=>null};
export const preloadReportMarkdown=()=>import('react-markdown');

export default function ReportMarkdown({ children, citations, onRendered }: { children: string; citations?:ReadonlyMap<string,ReportCitation>; onRendered?:()=>void }) {
  const [Renderer, setRenderer] = useState<typeof Markdown | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const renderedText = useRef(children);
  const focusBeforeUpgrade = useRef<{trigger:HTMLElement; index:number; top:number; text:string}|null>(null);
  useEffect(() => {
    let active = true;
    void preloadReportMarkdown().then(({ default: render }) => {
      if (!active) return;
      const trigger = document.activeElement;
      const root = content.current;
      if (root && trigger instanceof HTMLElement && root.contains(trigger) && trigger.dataset.researchReference) {
        const index = matchingResearchCitations(trigger,root).indexOf(trigger);
        if (index>=0) focusBeforeUpgrade.current = {trigger,index,top:trigger.getBoundingClientRect().top,text:renderedText.current};
      }
      setRenderer(() => render);
    }, () => {
      // The report stays readable if an update or offline connection prevents loading the renderer.
    });
    return () => { active = false; };
  }, []);
  useLayoutEffect(()=>{
    renderedText.current = children;
    if (!Renderer) return;
    const prior = focusBeforeUpgrade.current;
    focusBeforeUpgrade.current = null;
    const root = content.current;
    if (!prior || !root || prior.text!==children || document.activeElement!==document.body) return;
    const target = matchingResearchCitations(prior.trigger,root)[prior.index];
    if (target) focusResearchCitation(target,prior.top);
  },[Renderer,children]);
  useEffect(()=>{ onRendered?.(); },[children,citations,onRendered,Renderer]);
  const labels=citations && new Set(citations.keys());
  return <citationContext.Provider value={citations}><div ref={content} className="markdown">
    {Renderer ? <Renderer components={labels?researchComponents:undefined} remarkPlugins={labels?[researchReferencePlugin(labels)]:undefined}>{children}</Renderer>
      : <p style={{ whiteSpace: 'pre-wrap' }}>{labels ? researchReferenceSegments(children,labels).map((part,index)=>part.label
        ? <ResearchLink key={index} href={researchReferencePrefix+encodeURIComponent(part.label)}>{part.text}</ResearchLink> : part.text) : children}</p>}
  </div></citationContext.Provider>;
}
