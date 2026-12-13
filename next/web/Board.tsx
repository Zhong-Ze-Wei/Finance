import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, EyeOff, GripVertical, LoaderCircle, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { Dashboard, PositionView } from '../shared/contracts.ts';
import { api, ApiError, json } from './api.ts';
import { ErrorBox, Modal } from './components.tsx';
import { boardCardLists, mergeBoardDraft, moveVisibleCard, orderedIds, toggleCard, type BoardPreferences } from './board.ts';
import AssetFilters from './AssetFilters.tsx';
import { assetCategory, categoryLabel, type AssetCategory } from './asset-categories.ts';
import { useAnimatedGrid } from './useAnimatedGrid.ts';

export default function BoardManager({ positions, board, initialCategory='all', assetNotice='', suspended=false, onClose, onSaved, onRefresh, onEdit, onAdd, onDelete }: {
  positions: PositionView[]; board: BoardPreferences; onClose: () => void; onSaved: (saved: BoardPreferences) => void; onRefresh: () => Promise<Dashboard | undefined>;
  onEdit: (position: PositionView) => void; onAdd: () => void; onDelete: (position: PositionView) => void;
  initialCategory?: AssetCategory; assetNotice?:string; suspended?: boolean;
}) {
  const [base, setBase] = useState(() => ({ version: board.version, order: orderedIds(positions.map(position => position.id), board.order), hiddenIds: board.hiddenIds }));
  const [order, setOrder] = useState(base.order);
  const [hiddenIds, setHidden] = useState(base.hiddenIds);
  const [dragged, setDragged] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [category, setCategory] = useState<AssetCategory>(initialCategory);
  const [search, setSearch] = useState('');
  const [mobilePanel, setMobilePanel] = useState<'shown' | 'library'>(() => board.order.some(id => !board.hiddenIds.includes(id)) ? 'shown' : 'library');
  const [announcement, setAnnouncement] = useState('');
  const [discard, setDiscard] = useState<{ action: () => void; intent: 'close' | 'edit' | 'add' | 'delete' | 'reload' } | null>(null);
  const shownGrid = useRef<HTMLDivElement>(null), libraryGrid = useRef<HTMLDivElement>(null);
  const panelPicker = useRef<HTMLDivElement>(null);
  const shownHeading = useRef<HTMLHeadingElement>(null), libraryHeading = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useRef<{ area: 'shown' | 'library'; id?: string } | null>(null);
  const {visible, shown, stored, library, byId, sortable} = boardCardLists(positions, order, hiddenIds, category, search);
  useAnimatedGrid(shownGrid, `${mobilePanel}:${shown.join(',')}`);
  useAnimatedGrid(libraryGrid, `${mobilePanel}:${library.map(position => position.id).join(',')}`);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const { area, id } = pendingFocus.current;
    const grid = area === 'shown' ? shownGrid.current : libraryGrid.current;
    const card = [...(grid?.querySelectorAll<HTMLElement>('[data-layout-id]') || [])].find(element => element.dataset.layoutId === id);
    const panelButton = panelPicker.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    const heading = area === 'library' ? libraryHeading.current : shownHeading.current;
    const target = card?.querySelector<HTMLButtonElement>('button') ||
      (panelButton?.getClientRects().length ? panelButton : heading);
    target?.focus({ preventScroll: true });
    if (target !== panelButton) target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    pendingFocus.current = null;
  }, [hiddenIds]);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null); const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(order) !== JSON.stringify(base.order) ||
    hiddenIds.length !== base.hiddenIds.length || hiddenIds.some(id => !base.hiddenIds.includes(id));
  const changedOnServer = conflict || board.version !== base.version || JSON.stringify(board.order) !== JSON.stringify(base.order);
  useLayoutEffect(() => {
    if (!dirty && changedOnServer && !conflict && !saving) {
      setBase(board);
      setOrder(board.order);
      setHidden(board.hiddenIds);
    }
  }, [board, dirty, changedOnServer, conflict, saving]);
  function leave(action: () => void, intent: NonNullable<typeof discard>['intent'] = 'close', trigger?: HTMLButtonElement) {
    if (saving) return;
    trigger?.focus({preventScroll:true});
    if (dirty) {
      setDiscard({ action, intent });
    } else action();
  }
  async function reload(keepDraft = false) {
    setSaving(true);
    try {
      const latest = await onRefresh();
      if (!latest) {
        setError('无法读取最新排列，草稿已保留。请重试。');
        return;
      }
      const next = {
        version: latest.board.version,
        order: orderedIds(latest.positions.map(position => position.id), latest.board.order),
        hiddenIds: latest.board.hiddenIds,
      };
      const merged = keepDraft ? mergeBoardDraft(base, {...base,order,hiddenIds}, next) : next;
      if (!merged) {
        setError('两个页面的排序无法同时保留。草稿未改动；可调整顺序后再尝试保留修改，或舍弃草稿读取服务器排列。');
        setConflict(true);
        return;
      }
      setBase(next);
      setOrder(merged.order);
      setHidden(merged.hiddenIds);
      setAnnouncement(keepDraft ? '已合并，请确认后保存。' : '');
      setError(null);
      setConflict(false);
    } finally {
      setSaving(false);
    }
  }
  async function save(afterSave = onClose) {
    if (saving || !dirty || changedOnServer) return;
    setSaving(true); setError(null);
    try {
      const saved = await api<BoardPreferences>('/board', json({ version: base.version, order, hiddenIds }, 'PUT'));
      onSaved(saved);
      setBase(saved);
      setOrder(saved.order);
      setHidden(saved.hiddenIds);
      setAnnouncement('');
      setDiscard(null);
      afterSave();
    }
    catch (e) {
      setDiscard(null);
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setError(null);
        await onRefresh();
      } else {
        setError((e as Error).message);
      }
    } finally {
      setSaving(false);
    }
  }
  function switchPanel(panel: 'shown' | 'library') {
    setMobilePanel(panel);
    setExpandedId(null);
  }
  function revealFilterMatches(nextCategory: AssetCategory, query: string) {
    const matches = boardCardLists(positions, order, hiddenIds, nextCategory, query);
    if (mobilePanel === 'shown' && !matches.shown.length && matches.library.length) setMobilePanel('library');
    if (mobilePanel === 'library' && !matches.library.length && matches.shown.length) setMobilePanel('shown');
  }
  function updateSearch(value: string) {
    setSearch(value);
    setExpandedId(null);
    if (value.trim()) revealFilterMatches(category, value);
  }
  function updateCategory(value: AssetCategory) {
    setCategory(value);
    setExpandedId(null);
    if (value !== 'all') revealFilterMatches(value, search);
  }
  function moveShown(source: string, target?: string) {
    if (!target || target === source) return;
    const next = moveVisibleCard(order, hiddenIds, source, target, sortable);
    const rank = next.filter(id => byId.has(id) && !hiddenIds.includes(id)).indexOf(source) + 1;
    setOrder(next);
    setAnnouncement(`${byId.get(source)?.instrument.name} 已移至第 ${rank} 位`);
  }
  function changeVisibility(id: string, index: number, hidden: boolean) {
    const siblings = hidden ? library.map(item => item.id) : shown;
    const next = siblings[index + 1] || siblings[index - 1];
    if (hidden && !next) {
      pendingFocus.current = { area: 'shown', id };
      setMobilePanel('shown');
    } else pendingFocus.current = { area: hidden ? 'library' : 'shown', id: next };
    setExpandedId(null);
    setHidden(current => toggleCard(order, current, id));
    setAnnouncement(`${byId.get(id)?.instrument.name}${hidden ? '已加入看板' : '已移至资产库'}`);
  }
  function renderCard(id: string, index: number, hidden: boolean) {
    const position = byId.get(id);
    if (!position) return null;
    const {instrument} = position;
    const expanded = expandedId === id;
    const rank = visible.indexOf(id);
    const sortIndex = sortable.indexOf(id);
    const canReorder = !hidden && sortable.length > 1;
    const draggable = !saving && canReorder && !search.trim();
    return <div key={id} data-layout-id={id} className={`board-manager__row asset-category--${assetCategory(instrument)} ${hidden ? 'board-manager__row--hidden' : ''} ${dragged === id ? 'board-manager__row--dragging' : ''}`}
      draggable={draggable} onDragStart={event => {
        if (!draggable || (event.target as Element).closest('button')) { event.preventDefault(); return; }
        setDragged(id);
        event.dataTransfer.effectAllowed = 'move';
      }} onDragEnd={() => setDragged(null)} onDragOver={event => { if (draggable && dragged) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); if (draggable && dragged) moveShown(dragged,id); setDragged(null); }}>
      <div className="board-manager__card-header"><span className="board-manager__number">{hidden ? categoryLabel(instrument) : String(rank + 1).padStart(2, '0')}</span>{draggable && <GripVertical className="board-manager__grip" size={16} aria-hidden="true" />}</div>
      <div className="board-manager__identity"><strong>{instrument.name}</strong><span>{instrument.symbol}{position.holdingEnabled === false ? '' : ` · ${position.account}`}</span></div>
      <div className="board-manager__actions">
        <button className="button button--ghost board-manager__visibility" aria-label={`${hidden ? '显示' : '隐藏'} ${instrument.name}`} disabled={saving} onClick={() => changeVisibility(id,index,hidden)}>{hidden ? <Plus size={15} /> : <EyeOff size={15} />}{hidden ? '加入看板' : '隐藏'}</button>
        <button className="button button--icon" aria-label={`更多操作 ${instrument.name}`} aria-expanded={expanded} aria-controls={expanded ? `board-actions-${id}` : undefined} disabled={saving} onClick={() => setExpandedId(expanded ? null : id)}><MoreHorizontal size={18} /></button>
      </div>
      {expanded && <div id={`board-actions-${id}`} className="board-manager__secondary">
        {canReorder && <><button className="button button--ghost" aria-label={`前移 ${instrument.name}`} disabled={sortIndex === 0 || saving} onClick={() => moveShown(id,sortable[sortIndex - 1])}><ArrowLeft className="board-manager__move-icon" size={15} />{category==='all'?'前移':'同类前移'}</button><button className="button button--ghost" aria-label={`后移 ${instrument.name}`} disabled={sortIndex === sortable.length - 1 || saving} onClick={() => moveShown(id,sortable[sortIndex + 1])}><ArrowRight className="board-manager__move-icon" size={15} />{category==='all'?'后移':'同类后移'}</button></>}
        <button className="button button--ghost" aria-label={`编辑 ${instrument.name}`} disabled={saving} onClick={event=>leave(()=>onEdit(position),'edit',event.currentTarget)}><Pencil size={15} />编辑</button>
        <button className="button button--ghost button--danger" aria-label={`删除 ${instrument.name}`} disabled={saving} onClick={event=>leave(()=>onDelete(position),'delete',event.currentTarget)}><Trash2 size={15} />删除</button>
      </div>}
    </div>;
  }
  const saveAndContinue = discard && (discard.intent === 'add' || discard.intent === 'edit');
  return <><Modal title="管理卡片" subtitle="隐藏卡片后，提醒继续运行。" suspended={suspended || Boolean(discard)} onClose={() => leave(onClose)} wide variant="center" className="modal--board">
    <ErrorBox message={error} />
    {changedOnServer && <div className="notice board-conflict" role="status">
      <span>{dirty ? '另一页面更新了卡片。你的草稿仍保留。' : '服务器上的卡片已更新。'}</span>
      <div className="board-conflict__actions">
        {dirty && <button className="button" disabled={saving} onClick={() => void reload(true)}>保留我的修改</button>}
        <button className="button button--ghost" disabled={saving} onClick={event=>leave(()=>void reload(),'reload',event.currentTarget)}>{dirty ? '舍弃草稿' : '读取最新排列'}</button>
      </div>
    </div>}
    <div className="board-manager__filters">
      <div ref={panelPicker} className="board-manager__view" role="group" aria-label="卡片显示状态">
        <button type="button" aria-pressed={mobilePanel === 'shown'} aria-controls="board-manager-shown" onClick={() => switchPanel('shown')}>已显示 <span>{shown.length}</span></button>
        <button type="button" aria-pressed={mobilePanel === 'library'} aria-controls="board-manager-library" onClick={() => switchPanel('library')}>已隐藏 <span>{library.length}</span></button>
      </div>
      <AssetFilters positions={positions} value={category} onChange={updateCategory} label="管理卡片分类" />
      <div className="board-manager__search"><Search size={17} aria-hidden="true"/><input type="search" value={search} aria-label="查找已有资产" placeholder="搜索名称或代码" onChange={event=>updateSearch(event.target.value)} onKeyDown={event=>{
        if (event.key !== 'Escape' || !search) return;
        event.preventDefault();
        event.stopPropagation();
        updateSearch('');
      }}/></div>
    </div>
    <div className="board-manager__columns" data-mobile-panel={mobilePanel}><section id="board-manager-shown" aria-label="已显示的卡片"><div className="board-manager__toolbar"><h3 ref={shownHeading} tabIndex={-1}>已显示 <span>{shown.length}</span></h3></div>
      <div className="board-manager__list" ref={shownGrid}>{shown.map((id, index) => renderCard(id, index, false))}</div>
      {!shown.length && <p className="board-manager__empty">{search.trim() ? '已显示的卡片没有匹配项。' : category!=='all' ? '这个分类暂无已显示卡片。' : '可从已隐藏的资产中加入卡片。'}</p>}
    </section>
    <section id="board-manager-library" className="board-library" aria-label="更多资产库"><div className="board-manager__toolbar"><h3 ref={libraryHeading} tabIndex={-1}>已隐藏 <span>{library.length}</span></h3></div>
      <div className="board-manager__list" ref={libraryGrid}>{library.map((position, index) => renderCard(position.id, index, true))}</div>
      {!library.length && <p className="board-manager__empty">{search.trim() ? '已隐藏的卡片没有匹配项。' : stored.length ? '这个分类没有隐藏资产。' : '所有资产都已显示在看板中。'}</p>}
    </section></div>
    <div className="modal__actions board-manager__footer"><button className="button button--ghost" disabled={saving} onClick={event=>leave(onAdd,'add',event.currentTarget)}><Plus size={16} />添加资产</button><span role="status">{changedOnServer ? '先处理排列冲突' : dirty ? announcement || '有未保存修改' : assetNotice || announcement}</span><button className="button button--primary" disabled={saving || !dirty || changedOnServer} onClick={() => void save()}>{saving ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}保存排列</button></div>
  </Modal>
  {discard && <Modal title="排列尚未保存" variant="center" onClose={() => { if (!saving) setDiscard(null); }}>
    <p>{discard.intent === 'reload' ? '读取服务器排列会舍弃这次修改。' : saveAndContinue ? '可以先保存排序和显示状态，再打开资产表单。' : '是否保留这次排序和显示状态的修改？'}</p>
    {changedOnServer && (saveAndContinue || discard.intent === 'close') && <p className="form-note">服务器排列已更新，继续编辑可处理冲突。</p>}
    <div className="modal__actions">
      <button className="button" disabled={saving} onClick={() => setDiscard(null)}>继续编辑</button>
      <button className="button" disabled={saving} onClick={() => {
        setDiscard(null);
        if (discard.intent === 'add' || discard.intent === 'edit' || discard.intent === 'delete') {
          setBase(board);
          setOrder(board.order);
          setHidden(board.hiddenIds);
          setAnnouncement('');
          setError(null);
          setConflict(false);
        }
        discard.action();
      }}>{discard.intent === 'reload' ? '放弃并重新读取' : '放弃修改'}</button>
      {(saveAndContinue || discard.intent === 'close') && <button className="button button--primary" disabled={saving || changedOnServer} onClick={()=>void save(discard.action)}>{saving ? '正在保存…' : saveAndContinue ? '保存并继续' : '保存并关闭'}</button>}
    </div>
  </Modal>}
  </>;
}
