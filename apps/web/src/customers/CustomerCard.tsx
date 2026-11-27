/**
 * 看板和按销售里的客户卡片（设计规范 .hc-card）。
 * 卡片只放客户名、归属销售、预算、最近动向、超期和冲突标记，其余信息在详情里（第 7 节）。
 * 卡片菜单里有“改状态”，和拖动弹的是同一个确认框，给不方便拖的时候用。
 */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { formatBudgetShort, type CustomerListItem } from '@hc/shared';
import { Icon } from '../shell/Icon';
import { ConflictMark, OverdueTag, StatusTag } from '../ui/tags';

function CardMenu({ name, onChangeStatus, onAddFollowup, onOpen }: { name: string; onChangeStatus?: () => void; onAddFollowup?: () => void; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    // 菜单里的点击不要冒泡到卡片上（卡片点了会打开详情）
    <div ref={wrapRef} className="app-card-menu" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm"
        aria-label={`「${name}」的更多操作`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="more" small />
      </button>
      {open && (
        <div className="hc-menu app-card-menu__list" role="menu">
          {onChangeStatus && (
            <button type="button" role="menuitem" className="hc-menu__item" onClick={pick(onChangeStatus)}>
              <Icon name="arrowRight" small />
              改状态
            </button>
          )}
          {onAddFollowup && (
            <button type="button" role="menuitem" className="hc-menu__item" onClick={pick(onAddFollowup)}>
              <Icon name="pen" small />
              新增跟进
            </button>
          )}
          <button type="button" role="menuitem" className="hc-menu__item" onClick={pick(onOpen)}>
            <Icon name="file" small />
            打开详情
          </button>
        </div>
      )}
    </div>
  );
}

export interface CustomerCardProps {
  item: CustomerListItem;
  showOwner: boolean;
  /** 按销售里没有状态列，卡片上写状态 */
  showStatus?: boolean;
  draggable?: boolean;
  dragging?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onOpen: () => void;
  onChangeStatus?: () => void;
  onAddFollowup?: () => void;
}

export function CustomerCard({
  item,
  showOwner,
  showStatus = false,
  draggable = false,
  dragging = false,
  onDragStart,
  onDragEnd,
  onOpen,
  onChangeStatus,
  onAddFollowup,
}: CustomerCardProps) {
  const overdue = item.reminder.kind === 'over' || item.reminder.kind === 'due';
  return (
    <article
      className={`hc-card${dragging ? ' is-dragging' : ''}${draggable ? '' : ' app-card--static'}`}
      draggable={draggable}
      tabIndex={0}
      aria-label={`${item.name}，打开详情`}
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.setData('text/plain', String(item.id));
        e.dataTransfer.effectAllowed = 'move';
        onDragStart?.();
      }}
      onDragEnd={() => onDragEnd?.()}
      onClick={onOpen}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="app-card-top">
        <b className="hc-card__name">{item.name}</b>
        <CardMenu name={item.name} onChangeStatus={onChangeStatus} onAddFollowup={onAddFollowup} onOpen={onOpen} />
      </div>
      <div className="hc-card__meta">
        {showStatus && <StatusTag status={item.status} />}
        {showOwner && (
          <>
            <span className="hc-avatar hc-avatar--sm">{item.owner.name.slice(0, 1)}</span>
            {item.owner.name}
          </>
        )}
        {item.budgetAmount !== null && <span className="hc-card__budget">{formatBudgetShort(item.budgetAmount)}</span>}
      </div>
      {item.lastActivity && (
        <p className="hc-card__recent">
          {item.lastActivity.label} · {item.lastActivity.note}
        </p>
      )}
      {(overdue || item.conflictPending) && (
        <div className="app-card-tags">
          <OverdueTag reminder={item.reminder} quietWhenOff />
          {item.conflictPending && <ConflictMark />}
        </div>
      )}
    </article>
  );
}
