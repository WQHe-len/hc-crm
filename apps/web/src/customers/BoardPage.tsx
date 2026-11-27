/**
 * 客户 · 看板（规则文档 6.3、第 7 节）：每个状态一列，一张卡片一个客户，列内最急的在上面。
 * 拖动卡片换列先弹确认框；卡片菜单里也有“改状态”。和列表共用一行筛选。
 */
import { useState, type DragEvent } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BoardResponse, CustomerListItem } from '@hc/shared';
import { api } from '../api/client';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { StatusTag } from '../ui/tags';
import { CustomerCard } from './CustomerCard';
import { ExportMenu } from './ExportMenu';
import { CustomerFilters, filterApiQuery, hasActiveFilter, useFilterParams } from './filters';
import { ImportButton } from './ImportDialog';
import { NewFollowupButton } from './NewFollowupButton';
import { useOpenCustomer } from './openCustomer';
import { StatusChangeDialog } from './StatusChangeDialog';

export function BoardPage() {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const { params, update } = useFilterParams();
  const openCustomer = useOpenCustomer();
  const query = filterApiQuery(params);
  const board = useQuery({
    queryKey: ['customers', 'board', query],
    queryFn: () => api<BoardResponse>(`/api/customers/board${query ? `?${query}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const [dragging, setDragging] = useState<CustomerListItem | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [change, setChange] = useState<{ customer: CustomerListItem; target?: string } | null>(null);

  const canDropOn = (statusKey: string) => dragging !== null && dragging.status?.key !== statusKey;

  return (
    <div className="app-page app-page--board">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">看板</h1>
          <p className="hc-cap">{board.data ? `共 ${board.data.total} 个客户 · 拖动卡片换状态` : ' '}</p>
        </div>
      </div>
      <CustomerFilters
        params={params}
        update={update}
        actions={
          <>
            <ImportButton />
            <ExportMenu params={params} />
            <NewFollowupButton />
          </>
        }
      />

      {board.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : board.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">看板没读出来</span>
          <span className="hc-cap">{board.error.message}</span>
        </div>
      ) : (
        <>
          {board.data.total === 0 && hasActiveFilter(params) && (
            <div className="hc-alert hc-alert--neutral">
              <Icon name="search" small />
              <span>没有符合筛选条件的客户</span>
            </div>
          )}
          <div className="hc-board" aria-label="看板">
            {board.data.columns.map((col) => (
              <section
                key={col.status.key}
                className={`hc-col${dropTarget === col.status.key ? ' is-drop-target' : ''}`}
                aria-label={`${col.status.label}，${col.items.length} 个客户`}
                onDragOver={(e: DragEvent) => {
                  if (!canDropOn(col.status.key)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropTarget !== col.status.key) setDropTarget(col.status.key);
                }}
                onDragLeave={(e: DragEvent) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
                }}
                onDrop={(e: DragEvent) => {
                  e.preventDefault();
                  setDropTarget(null);
                  if (dragging && canDropOn(col.status.key)) setChange({ customer: dragging, target: col.status.key });
                  setDragging(null);
                }}
              >
                <div className="hc-col__head">
                  <StatusTag status={col.status} />
                  <span className="hc-count">{col.items.length}</span>
                  {col.status.terminal && <span className="hc-cap app-push-right">不提醒</span>}
                </div>
                <div className="hc-col__body">
                  {col.items.length === 0 ? (
                    <div className="hc-col__empty">{dragging && canDropOn(col.status.key) ? '拖到这里' : '没有客户'}</div>
                  ) : (
                    col.items.map((item) => (
                      <CustomerCard
                        key={item.id}
                        item={item}
                        showOwner={!isSales}
                        draggable
                        dragging={dragging?.id === item.id}
                        onDragStart={() => setDragging(item)}
                        onDragEnd={() => {
                          setDragging(null);
                          setDropTarget(null);
                        }}
                        onOpen={() => openCustomer(item.id)}
                        onChangeStatus={() => setChange({ customer: item })}
                        onAddFollowup={() => openCustomer(item.id, { followup: true })}
                      />
                    ))
                  )}
                </div>
              </section>
            ))}
          </div>
        </>
      )}

      {change && <StatusChangeDialog customer={change.customer} target={change.target} onClose={() => setChange(null)} />}
    </div>
  );
}
