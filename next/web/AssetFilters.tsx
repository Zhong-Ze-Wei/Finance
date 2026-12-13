import { useLayoutEffect, useRef, useState } from 'react';
import { ListFilter } from 'lucide-react';
import type { PositionView } from '../shared/contracts.ts';
import { assetCategories, assetCategory, type AssetCategory } from './asset-categories.ts';
import { Modal } from './Modal.tsx';

type AssetFilterProps = {
  positions: PositionView[]; value: AssetCategory; onChange: (value: AssetCategory) => void; label: string; showEmpty?: boolean;
};

export default function AssetFilters({ positions, value, onChange, label, showEmpty = false }: AssetFilterProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const counts = new Map(assetCategories.map(([id]) => [id, id === 'all' ? positions.length : positions.filter(position => assetCategory(position.instrument) === id).length]));
  const available = assetCategories.filter(([id]) => showEmpty || counts.get(id) || id === 'all' || id === value);
  const signature = available.map(([id]) => `${id}:${counts.get(id)}`).join(',');
  useLayoutEffect(() => {
    const measure = () => {
      const active = ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (active) setIndicator({ left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight });
    };
    measure(); const observer = new ResizeObserver(measure); if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [value, signature]);
  return <div className="asset-filters" role="group" aria-label={label} ref={ref}>
    <span className="asset-filters__indicator" aria-hidden="true" style={{ width: indicator.width, height: indicator.height, transform: `translate(${indicator.left}px, ${indicator.top}px)` }} />
    {available.map(([id, text]) => <button key={id} aria-pressed={value === id} className={value === id ? 'is-active' : ''} onClick={() => onChange(id)}>{text}<span>{counts.get(id)}</span></button>)}
  </div>;
}

export function CompactAssetFilters({ positions, value, onChange, label }: AssetFilterProps) {
  const [open, setOpen] = useState(false);
  const current = assetCategories.find(([id]) => id === value)?.[1];
  const count = value === 'all' ? positions.length : positions.filter(position => assetCategory(position.instrument) === value).length;
  return <>
    <button type="button" className="button asset-filters-compact" aria-label={`筛选关注，当前 ${current} ${count} 项`}
      aria-haspopup="dialog" aria-expanded={open} onClick={event => {
        event.currentTarget.focus({preventScroll:true});
        setOpen(true);
      }}><ListFilter size={15} aria-hidden="true"/>{current}<small>{count}</small></button>
    {open && <Modal title="筛选关注" variant="center" className="modal--watchlist-filter" onClose={() => setOpen(false)}>
      <AssetFilters positions={positions} value={value} label={label} onChange={category => {
        onChange(category);
        setOpen(false);
      }}/>
    </Modal>}
  </>;
}
