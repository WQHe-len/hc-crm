/**
 * 客户 · 列表（规则文档 6.3）。筛选条件写在网址里，打开、关闭详情不重载页面（12 节）。
 * 和看板、按销售共用一行筛选；详情抽屉由外框统一渲染。
 */
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { formatBudgetShort, type CustomerListResponse, type CustomerSort } from '@hc/shared';
import { api, downloadFile, messageOf } from '../api/client';
import { useToast } from '../ui/Toast';
import { ExportMenu } from './ExportMenu';
import { ImportButton } from './ImportDialog';
import { formatBizDate } from '../lib/format';
import { currentSearchParams } from '../lib/urlParams';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { ConflictMark, OverdueTag, StatusTag } from '../ui/tags';
import { CustomerFilters, filterApiQuery, hasActiveFilter, useFilterParams } from './filters';
import { useNewClaim } from './newClaim';
import { NewFollowupButton } from './NewFollowupButton';
import { useOpenCustomer } from './openCustomer';
import { TransferModal } from './TransferModal';

function SortHeader({ label, sortKey, params, onSort }: { label: string; sortKey: CustomerSort; params: URLSearchParams; onSort: (k: CustomerSort) => void }) {
  const current = params.get('sort') ?? 'reported';
  const order = params.get('order') ?? (current === 'name' ? 'asc' : 'desc');
  const active = current === sortKey;
  return (
    <th aria-sort={active ? (order === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => onSort(sortKey)}>
        {label}
        {active && <span aria-hidden="true">{order === 'asc' ? '↑' : '↓'}</span>}
      </button>
    </th>
  );
}

function Pagination({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const nums = Array.from({ length: pages }, (_, i) => i + 1).filter((n) => n === 1 || n === pages || Math.abs(n - page) <= 2);
  return (
    <nav className="hc-pagination" aria-label="翻页">
      <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="上一页">
        ‹
      </button>
      {nums.map((n, i) => (
        <span key={n} className="app-row-actions">
          {i > 0 && (nums[i - 1] ?? n) < n - 1 && <span className="hc-cap">…</span>}
          <button type="button" aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>
            {n}
          </button>
        </span>
      ))}
      <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="下一页">
        ›
      </button>
    </nav>
  );
}

export function CustomerListPage() {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const { params, update } = useFilterParams();
  const openNewClaim = useNewClaim();
  const openCustomer = useOpenCustomer();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [transferring, setTransferring] = useState(false);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();

  const query = filterApiQuery(params, { paging: true });
  const list = useQuery({
    queryKey: ['customers', query],
    queryFn: () => api<CustomerListResponse>(`/api/customers${query ? `?${query}` : ''}`),
    placeholderData: keepPreviousData,
  });

  function sortBy(key: CustomerSort) {
    const now = currentSearchParams();
    const current = now.get('sort') ?? 'reported';
    const order = now.get('order') ?? (current === 'name' ? 'asc' : 'desc');
    if (current === key) update({ order: order === 'asc' ? 'desc' : 'asc' });
    else update({ sort: key, order: key === 'name' ? 'asc' : 'desc' });
  }

  const items = list.data?.items ?? [];
  const allOnPageSelected = items.length > 0 && items.every((i) => selected.has(i.id));
  const filtered = hasActiveFilter(params);

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">{isSales ? '我的客户' : '客户'}</h1>
          <p className="hc-cap">{list.data ? `共 ${list.data.total} 个客户` : ' '}</p>
        </div>
        <div className="app-page__actions">
          <button
            type="button"
            className="hc-btn hc-btn--secondary"
            aria-pressed={selecting}
            onClick={() => {
              setSelecting((v) => !v);
              setSelected(new Set());
            }}
          >
            {selecting ? '取消选择' : '选择'}
          </button>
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

      {selecting && (
        <div className="hc-batchbar">
          <b>已选 {selected.size} 个客户</b>
          <button
            type="button"
            className="hc-btn hc-btn--sm"
            disabled={selected.size === 0 || exporting}
            onClick={() => {
              setExporting(true);
              downloadFile(`/api/export/customers?format=xlsx&ids=${[...selected].join(',')}`)
                .catch((err) => toast(messageOf(err), { error: true }))
                .finally(() => setExporting(false));
            }}
          >
            {exporting && <span className="hc-spinner" />}
            导出所选
          </button>
          {!isSales && (
            <button type="button" className="hc-btn hc-btn--sm" disabled={selected.size === 0} onClick={() => setTransferring(true)}>
              批量转移
            </button>
          )}
        </div>
      )}

      {list.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : list.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">客户列表没读出来</span>
          <span className="hc-cap">{list.error.message}</span>
        </div>
      ) : items.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="users" />
          </span>
          <span className="hc-empty__title">{filtered ? '没有符合条件的客户' : '还没有客户'}</span>
          {!filtered && (
            <button type="button" className="hc-btn hc-btn--primary hc-btn--sm" onClick={openNewClaim}>
              <Icon name="plus" small />
              新建报备
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="hc-table-wrap">
            <table className="hc-table">
              <thead>
                <tr>
                  {selecting && (
                    <th className="is-check">
                      <input
                        type="checkbox"
                        aria-label="全选这一页"
                        checked={allOnPageSelected}
                        onChange={(e) => {
                          const next = new Set(selected);
                          for (const i of items) {
                            if (e.target.checked) next.add(i.id);
                            else next.delete(i.id);
                          }
                          setSelected(next);
                        }}
                      />
                    </th>
                  )}
                  <SortHeader label="客户" sortKey="name" params={params} onSort={sortBy} />
                  {!isSales && <th>归属销售</th>}
                  <th>状态</th>
                  <SortHeader label="报备日期" sortKey="reported" params={params} onSort={sortBy} />
                  <SortHeader label="预算" sortKey="budget" params={params} onSort={sortBy} />
                  <SortHeader label="最近动向" sortKey="activity" params={params} onSort={sortBy} />
                  <th>超期</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <tr
                    key={c.id}
                    aria-selected={selecting ? selected.has(c.id) : undefined}
                    onClick={() => {
                      if (selecting) {
                        const next = new Set(selected);
                        if (next.has(c.id)) next.delete(c.id);
                        else next.add(c.id);
                        setSelected(next);
                      } else {
                        openCustomer(c.id);
                      }
                    }}
                  >
                    {selecting && (
                      <td className="is-check">
                        <input type="checkbox" aria-label={`选择 ${c.name}`} checked={selected.has(c.id)} readOnly />
                      </td>
                    )}
                    <td>
                      <div className="app-cell-inline">
                        <b>{c.name}</b>
                        {c.conflictPending && <ConflictMark />}
                      </div>
                    </td>
                    {!isSales && <td>{c.owner.name}</td>}
                    <td>
                      <StatusTag status={c.status} />
                    </td>
                    <td>{formatBizDate(c.firstReportedOn)}</td>
                    <td className="is-num">{formatBudgetShort(c.budgetAmount)}</td>
                    <td className="is-muted">{c.lastActivity ? `${c.lastActivity.label} · ${c.lastActivity.note}` : '—'}</td>
                    <td>
                      <OverdueTag reminder={c.reminder} quietWhenOff />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={list.data?.page ?? 1}
            total={list.data?.total ?? 0}
            pageSize={list.data?.pageSize ?? 50}
            onPage={(p) => update({ page: String(p) }, false)}
          />
        </>
      )}

      {transferring && (
        <TransferModal
          customerIds={[...selected]}
          onClose={() => setTransferring(false)}
          onDone={() => {
            setSelected(new Set());
            setSelecting(false);
          }}
        />
      )}
    </div>
  );
}
