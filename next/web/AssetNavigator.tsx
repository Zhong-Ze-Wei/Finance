import { useEffect, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { PositionView } from '../shared/contracts.ts';
import AssetFilters from './AssetFilters.tsx';
import { formatPrice } from './api.ts';
import { assetCategory, type AssetCategory } from './asset-categories.ts';
import { assetSearchKey, matchesAsset } from './board.ts';
import { Empty, Modal } from './components.tsx';

export default function AssetNavigator({selectedId, watchlist, fromResearch, onPick, onClose}: {
  selectedId: string | null; watchlist: PositionView[];
  fromResearch: boolean;
  onPick: (position: PositionView) => void; onClose: () => void;
}) {
  const [category, setCategory] = useState<AssetCategory>('all');
  const [search, setSearch] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const query = assetSearchKey(search);
  const matches = watchlist.filter(position => matchesAsset(position, query));
  const listed = matches.filter(position => category === 'all' || assetCategory(position.instrument) === category);
  // Focus desktop search on open. On touch devices the keyboard opens on demand.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (window.matchMedia('(pointer: fine)').matches) field.current?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return <Modal title={fromResearch ? '切换关注标的' : '查找关注'} variant="center" className="modal--asset-picker" onClose={onClose} restoreFocus={!fromResearch}>
    <label className="rule-inventory__search">
      <Search size={17} aria-hidden="true"/>
      <input type="search" ref={field} aria-label="按名称或代码查找关注" placeholder="名称或代码" value={search}
        onChange={event=>{setSearch(event.target.value);setCategory('all');}}
        onKeyDown={event=>{
          if (event.key==='Enter' && !event.nativeEvent.isComposing && listed.length===1) {
            event.preventDefault();
            onPick(listed[0]);
          }
        }}/>
    </label>
    <AssetFilters positions={matches} value={category} onChange={setCategory} label="查找关注的资产分类" />
    <div className="asset-picker">
      {listed.map(position=>{
        const instrument = position.instrument;
        const active = position.id===selectedId;
        return <button type="button" key={position.id} className="asset-picker__item" aria-pressed={active} onClick={()=>onPick(position)}>
          <span className="asset-picker__name"><strong>{instrument.name}</strong><small>{instrument.symbol}</small></span>
          <span className="asset-picker__quote"><strong>{formatPrice(position.quote?.price)} <small>{instrument.currency}</small></strong></span>
          <span className="asset-picker__selected" aria-hidden="true">{active && <Check size={16}/>}</span>
        </button>;
      })}
    </div>
    {!listed.length && <Empty title="没有匹配的关注卡片" detail="试试名称或代码，也可在管理卡片中查看已隐藏的资产。"/>}
  </Modal>;
}
