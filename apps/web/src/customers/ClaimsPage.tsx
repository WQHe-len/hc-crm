/** 客户 · 报备记录（只有销售有，规则文档 6.3）：撞单的客户不在“我的客户”里，结果在这里看 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CLAIM_KIND_LABEL, type MyClaimRow } from '@hc/shared';
import { api } from '../api/client';
import { formatBizDate, formatDateTime } from '../lib/format';
import { Icon } from '../shell/Icon';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';
import { ClaimStatusBadge } from '../ui/tags';
import { CaseNoteDialog } from './CaseNoteDialog';

export function ClaimsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [withdrawing, setWithdrawing] = useState<MyClaimRow | null>(null);
  const [noting, setNoting] = useState<MyClaimRow | null>(null);
  const claims = useQuery({ queryKey: ['claims', 'mine'], queryFn: () => api<MyClaimRow[]>('/api/claims/mine') });
  const rows = claims.data ?? [];

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">报备记录</h1>
          <p className="hc-cap">本人所有报备和结果。待裁定的报备可以给主管理员写说明，也可以撤回。</p>
        </div>
      </div>
      {claims.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : rows.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="file" />
          </span>
          <span className="hc-empty__title">还没有报备</span>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>客户</th>
                <th>类型</th>
                <th>状态</th>
                <th>报备日期</th>
                <th>录入时间</th>
                <th>说明</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <b>{r.customerName}</b>
                  </td>
                  <td>{CLAIM_KIND_LABEL[r.kind]}</td>
                  <td>
                    <ClaimStatusBadge status={r.status} />
                  </td>
                  <td>{formatBizDate(r.reportedOn)}</td>
                  <td>{formatDateTime(r.enteredAt)}</td>
                  <td className="is-muted">{r.publicNote || (r.status === 'transferred' ? '客户已转给别的同事' : '—')}</td>
                  <td>
                    <div className="app-row-actions">
                      {r.caseId !== null && (
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setNoting(r)}>
                          <Icon name="pen" small />
                          写说明
                        </button>
                      )}
                      {r.canWithdraw && (
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setWithdrawing(r)}>
                          <Icon name="undo" small />
                          撤回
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
      {noting && noting.caseId !== null && <CaseNoteDialog caseId={noting.caseId} customerName={noting.customerName} onClose={() => setNoting(null)} />}
      {withdrawing && (
        <ConfirmDialog
          title={`撤回对「${withdrawing.customerName}」的报备？`}
          message="撤回后，对应的冲突单会关闭。以后还想报备，需要重新提交。"
          confirmText="撤回"
          onConfirm={async () => {
            await api(`/api/claims/${withdrawing.id}/withdraw`, { method: 'POST', body: {} });
            await Promise.all([qc.invalidateQueries({ queryKey: ['claims'] }), qc.invalidateQueries({ queryKey: ['home'] })]);
            toast('报备已撤回');
          }}
          onClose={() => setWithdrawing(null)}
        />
      )}
    </div>
  );
}
