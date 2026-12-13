import { Component, type ReactNode } from 'react';
import { Inbox, LoaderCircle } from 'lucide-react';

export class DeferredPanelBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="workspace-opening" role="alert"><span>页面模块读取失败。</span><button className="text-button" onClick={()=>window.location.reload()}>重新载入</button></div>;
  }
}
export { default as PriceChart } from './PriceChart.tsx';
export { Modal } from './Modal.tsx';

export function Empty({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) {
  return <div className="empty"><div className="empty__icon"><Inbox size={25} /></div><h3>{title}</h3>{detail && <p>{detail}</p>}{action}</div>;
}

export function Loading({ text = '正在读取…' }: { text?: string }) { return <div className="loading"><LoaderCircle className="spin" size={20} /><span>{text}</span></div>; }

export function Field({ label, children, hint, className = '' }: { label: string; children: ReactNode; hint?: string; className?: string }) {
  return <label className={`field ${className}`}><span className="field__label">{label}</span>{children}{hint && <span className="field__hint">{hint}</span>}</label>;
}

export function Toggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`toggle ${checked ? 'toggle--on' : ''}`} onClick={() => onChange(!checked)}><span /></button>;
}

export function ErrorBox({ message }: { message: string | null }) { return message ? <div className="notice notice--danger" role="alert">{message}</div> : null; }

