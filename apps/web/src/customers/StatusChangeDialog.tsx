/**
 * 改状态的确认框（规则文档第 7 节）：看板拖动换列、卡片菜单“改状态”弹的都是它。
 * 写了说明，记一条动向，超期重新计时；不写说明，只改状态，超期提醒照旧。拖到终止态额外提示“将不再提醒”。
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CustomerListItem, MutationResult } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { useStatuses } from '../api/hooks';
import { refreshCustomerData } from '../lib/customerData';
import { Icon } from '../shell/Icon';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';
import { StatusTag } from '../ui/tags';

export function StatusChangeDialog({
  customer,
  target,
  onClose,
}: {
  customer: Pick<CustomerListItem, 'id' | 'name' | 'status'>;
  /** 拖到哪一列；从卡片菜单打开时不传，在框里选 */
  target?: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const statuses = useStatuses();
  const options = (statuses.data ?? []).filter((s) => s.key !== customer.status?.key);
  const [statusKey, setStatusKey] = useState(target ?? '');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = statuses.data?.find((s) => s.key === statusKey);

  async function submit() {
    if (!chosen) {
      setError('请选择要改成的状态');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api<MutationResult>(`/api/customers/${customer.id}/status`, {
        method: 'POST',
        body: { statusKey: chosen.key, ...(note.trim() ? { note } : {}) },
      });
      await refreshCustomerData(qc, customer.id);
      toast(note.trim() ? `已改为「${chosen.label}」，记了一次跟进` : `已改为「${chosen.label}」`);
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`修改「${customer.name}」的状态`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="hc-btn hc-btn--primary" onClick={() => void submit()} disabled={busy}>
            {busy && <span className="hc-spinner" />}
            确认修改
          </button>
        </>
      }
    >
      <div className="app-status-change">
        <StatusTag status={customer.status} />
        <Icon name="arrowRight" small />
        {target && chosen ? (
          <StatusTag status={chosen} />
        ) : (
          <div className="hc-input hc-input--sm app-filter-select">
            <select aria-label="改成" value={statusKey} onChange={(e) => setStatusKey(e.target.value)} autoFocus>
              <option value="">选择状态</option>
              {options.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" small />
          </div>
        )}
      </div>
      {chosen?.terminal && (
        <div className="hc-alert hc-alert--warning">
          <Icon name="alert" small />
          <span>「{chosen.label}」是终止状态，改过去以后这个客户将不再提醒。</span>
        </div>
      )}
      <div className="hc-field">
        <label className="hc-field__label" htmlFor="status-note">
          顺手写一句说明（选填）
        </label>
        <textarea id="status-note" className="hc-textarea" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        <span className="hc-field__help">写了说明算一次跟进，超期重新计时；不写只改状态，超期提醒照旧</span>
      </div>
      {error && (
        <div className="hc-alert hc-alert--danger" role="alert">
          <Icon name="alert" small />
          <span>{error}</span>
        </div>
      )}
    </Modal>
  );
}
