import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';

let modalCount = 0;
let originalOverflow = '';

export function Modal({ title, subtitle, children, onClose, wide = false, className = '', variant = 'sheet', suspended = false, parked = false, backLabel, restoreFocus = true }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean; className?: string; variant?: 'sheet' | 'center'; suspended?: boolean; parked?: boolean; backLabel?: string; restoreFocus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement|null>(null);
  const hidden = suspended || parked;
  const wasHidden = useRef(hidden);
  const parkedRef = useRef(parked);
  parkedRef.current = parked;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  const heading = useId();
  useLayoutEffect(() => {
    const resume = wasHidden.current && !hidden;
    wasHidden.current = hidden;
    if (!resume) return;
    const frame = requestAnimationFrame(() => {
      const target = lastFocus.current;
      (target?.isConnected && target.getClientRects().length && !target.matches(':disabled') ? target : ref.current)?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [hidden]);
  useLayoutEffect(() => {
    if (parked) return;
    if (modalCount++ === 0) {
      originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    return () => { if (--modalCount === 0) document.body.style.overflow = originalOverflow; };
  }, [parked]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const openDialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
    const parentDialog = openDialogs.slice(0, openDialogs.indexOf(ref.current!)).at(-1);
    const parentWasInert = parentDialog?.inert;
    // Settings contains nested forms. Inert must never disable a descendant dialog.
    const inertParent = parentDialog && !parentDialog.contains(ref.current);
    if (inertParent) parentDialog.inert = true;
    ref.current?.focus({preventScroll:true});
    const onKey = (event: KeyboardEvent) => {
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      if (dialogs.at(-1) !== ref.current) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); closeRef.current(); }
      if (event.key === 'Tab') {
        const items = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]') || [])].filter(item => item.getClientRects().length > 0 && !item.closest('[inert]'));
        const first = items[0], last = items.at(-1);
        const outside = !ref.current?.contains(document.activeElement);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current || outside)) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === ref.current || outside)) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (inertParent) parentDialog.inert = Boolean(parentWasInert);
      if (parkedRef.current || !restoreFocusRef.current) return;
      if (previous?.isConnected) previous.focus();
      else parentDialog?.focus();
    };
  }, []);
  return <div className={`modal__backdrop modal__backdrop--${variant}`} hidden={hidden} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className={`modal ${wide ? 'modal--wide' : ''} ${className}`} ref={ref} tabIndex={-1} role={hidden?undefined:'dialog'} aria-modal={hidden?undefined:true} aria-labelledby={heading}
      onFocus={e=>{if(e.target instanceof HTMLElement && e.target!==ref.current)lastFocus.current=e.target;}}>
      <header className="modal__header"><div>{backLabel && <button className="text-button modal__back" onClick={onClose}><ChevronLeft size={16}/>{backLabel}</button>}<h2 id={heading}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{!backLabel && <button className="button button--icon" aria-label="关闭对话框" onClick={onClose}><X size={20} /></button>}</header>
      <div className="modal__body">{children}</div>
    </div>
  </div>;
}
