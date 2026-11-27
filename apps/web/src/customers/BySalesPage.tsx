/**
 * 客户 · 按销售（规则文档 6.3，管理层和主管理员）：每位销售一栏，
 * 显示活跃客户数、超期数、本周已更新 X / Y，客户按超期周数排。和列表共用一行筛选。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BySalesResponse, SalesGroup } from '@hc/shared';
import { api } from '../api/client';
import { CustomerCard } from './CustomerCard';
import { ExportMenu } from './ExportMenu';
import { CustomerFilters, filterApiQuery, useFilterParams } from './filters';
import { ImportButton } from './ImportDialog';
import { NewFollowupButton } from './NewFollowupButton';
import { useOpenCustomer } from './openCustomer';

function SalesColumn({ group, onOpen, onFollowup }: { group: SalesGroup; onOpen: (id: number) => void; onFollowup: (id: number) => void }) {
  const ratio = group.activeCount > 0 ? Math.round((group.updatedThisWeek / group.activeCount) * 100) : 0;
  return (
    <section className="hc-col app-sales-col" aria-label={`${group.salesperson.name}的客户`}>
      <div className="hc-col__head">
        <span className="hc-avatar hc-avatar--sm">{group.salesperson.name.slice(0, 1)}</span>
        <b>{group.salesperson.name}</b>
        {!group.salesperson.active && <span className="hc-badge hc-badge--neutral">离职</span>}
        <span className="hc-count app-push-right">{group.items.length}</span>
      </div>
      <dl className="app-sales-stats">
        <div>
          <dt>活跃</dt>
          <dd>{group.activeCount}</dd>
        </div>
        <div>
          <dt>超期</dt>
          <dd className={group.overdueCount > 0 ? 'app-text-danger' : undefined}>{group.overdueCount}</dd>
        </div>
        <div>
          <dt>本周到期</dt>
          <dd>{group.dueCount}</dd>
        </div>
      </dl>
      <div className="app-sales-progress">
        <span className="hc-cap">
          本周已更新 {group.updatedThisWeek} / {group.activeCount}
        </span>
        <div
          className={`hc-progress${group.activeCount > 0 && group.updatedThisWeek === group.activeCount ? ' is-complete' : ''}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={group.activeCount}
          aria-valuenow={group.updatedThisWeek}
          aria-label="本周已更新"
        >
          <span style={{ width: `${ratio}%` }} />
        </div>
      </div>
      <div className="hc-col__body">
        {group.items.length === 0 ? (
          <div className="hc-col__empty">没有符合条件的客户</div>
        ) : (
          group.items.map((item) => (
            <CustomerCard
              key={item.id}
              item={item}
              showOwner={false}
              showStatus
              onOpen={() => onOpen(item.id)}
              onAddFollowup={() => onFollowup(item.id)}
            />
          ))
        )}
      </div>
    </section>
  );
}

export function BySalesPage() {
  const { params, update } = useFilterParams();
  const openCustomer = useOpenCustomer();
  const query = filterApiQuery(params);
  const data = useQuery({
    queryKey: ['customers', 'by-sales', query],
    queryFn: () => api<BySalesResponse>(`/api/customers/by-sales${query ? `?${query}` : ''}`),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="app-page app-page--board">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">按销售</h1>
          <p className="hc-cap">{data.data ? `共 ${data.data.total} 个客户 · 本周已更新只算手工跟进和周报导入` : ' '}</p>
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
      {data.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : data.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">没读出来</span>
          <span className="hc-cap">{data.error.message}</span>
        </div>
      ) : (
        <div className="hc-board" aria-label="按销售">
          {data.data.groups.map((g) => (
            <SalesColumn
              key={g.salesperson.id}
              group={g}
              onOpen={(id) => openCustomer(id)}
              onFollowup={(id) => openCustomer(id, { followup: true })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
