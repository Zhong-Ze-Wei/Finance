import { useLayoutEffect, useSyncExternalStore } from 'react';
import { Check, MoonStar, Sun, Trees } from 'lucide-react';
import type { AccountViewer, ThemeId } from '../shared/accounts.ts';
export const themes = [
  { id:'midnight', name:'夜航', description:'石墨与雾紫', icon:MoonStar },
  { id:'paper', name:'晨光', description:'暖白与松石', icon:Sun },
  { id:'forest', name:'松影', description:'深绿与薄荷', icon:Trees },
] as const;
const key='finance-theme';
function current():ThemeId { try { const value=localStorage.getItem(key);return themes.some(t=>t.id===value)?value as ThemeId:'midnight'; } catch {return 'midnight';} }
function subscribe(notify:()=>void) { window.addEventListener('finance:theme',notify);window.addEventListener('storage',notify);return()=>{window.removeEventListener('finance:theme',notify);window.removeEventListener('storage',notify);}; }
export function useTheme(viewer?:AccountViewer, loggedOut=false, pending:ThemeId|null=null) {
 const legacy=useSyncExternalStore(subscribe,current,()=>'midnight' as ThemeId);
 const theme=loggedOut?'midnight':pending??viewer?.theme??(viewer?.role==='member'?'midnight':legacy);
 useLayoutEffect(()=>{document.documentElement.dataset.theme=theme;},[theme]);
 return theme;
}
export function saveLocalTheme(theme:ThemeId) {
 try{localStorage.setItem(key,theme);}catch{}
 document.documentElement.dataset.theme=theme;
 window.dispatchEvent(new Event('finance:theme'));
}
export function ThemePicker({theme,onChoose}:{theme:ThemeId;onChoose:(theme:ThemeId)=>void}) {
 return <div className="theme-options" role="group" aria-label="界面主题">{themes.map(({id,name,description,icon:Icon})=><button type="button" key={id} data-theme={id} className={`theme-option ${theme===id?'is-active':''}`} aria-pressed={theme===id} onClick={()=>onChoose(id)}><span className="theme-option__preview"><i/><i/><i/><svg viewBox="0 0 140 42" aria-hidden="true"><path d="M0 35 L18 27 L34 30 L53 18 L67 23 L87 10 L106 14 L121 5 L140 8"/></svg></span><span className="theme-option__title"><Icon size={17}/><strong>{name}</strong>{theme===id&&<Check size={17}/>}</span><span>{description}</span></button>)}</div>;
}
