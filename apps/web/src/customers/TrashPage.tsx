/** 客户 · 回收站（规则文档第 10 节）：保留 30 天；销售只看到本人删除的，不能彻底删除 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CustomerListItem, CustomerListResponse } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { refreshCustomerData } from '../lib/customerData';
import { formatDateTime } from '../lib/format';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';

export function TrashPage() {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const qc = useQueryClient();
  const toast = useToast();
  const [purging, setPurging] = useState<CustomerListItem | null>(null);
  const list = useQuery({
    queryKey: ['customers', 'trash'],
    queryFn: () => api<CustomerListResponse>('/api/customers?trash=1&pageSize=200'),
  });
  const rows = list.data?.items ?? [];

  async function restore(c: CustomerListItem) {
    try {
      await api(`/api/customers/${c.id}/restore`, { method: 'POST', body: {} });
      await refreshCustomerData(qc);
      toast(`「${c.name}」已恢复`);
    } catch (err) {
      toast(messageOf(err), { error: true });
    }
  }

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">回收站</h1>
          <p className="hc-cap">删除的客户保留 30 天，到期自动彻底删除。{isSales ? '这里只显示你删除的客户。' : ''}</p>
        </div>
      </div>
      {list.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : rows.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="trash" />
          </span>
          <span className="hc-empty__title">回收站是空的</span>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>客户</th>
                {!isSales && <th>归属销售</th>}
                <th>删除时间</th>
                <th>剩余</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <b>{c.name}</b>
                  </td>
                  {!isSales && <td>{c.owner.name}</td>}
                  <td>{formatDateTime(c.deletedAt)}</td>
                  <td>{c.daysLeft} 天</td>
                  <td>
                    <div className="app-row-actions">
                      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => void restore(c)}>
                        <Icon name="restore" small />
                        恢复
                      </button>
                      {!isSales && (
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm hc-btn--danger-text" onClick={() => setPurging(c)}>
                          彻底删除
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {purging && (
        <ConfirmDialog
          danger
          title={`彻底删除「${purging.name}」？`}
          message="彻底删除后不能恢复，客户的报备和跟进记录会一起删掉；审计记录会保留。"
          confirmText="彻底删除"
          onConfirm={async () => {
            await api(`/api/customers/${purging.id}/purge`, { method: 'DELETE' });
            await qc.invalidateQueries({ queryKey: ['customers'] });
            toast(`「${purging.name}」已彻底删除`);
          }}
          onClose={() => setPurging(null)}
        />
      )}
    </div>
  );
}
