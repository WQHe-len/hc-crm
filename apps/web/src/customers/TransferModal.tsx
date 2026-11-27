/** 批量转移（离职交接，规则文档第 10 节） */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { TransferResult } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { useSalespersons } from '../api/hooks';
import { refreshCustomerData, refreshNotifications } from '../lib/customerData';
import { Icon } from '../shell/Icon';
import { SelectField } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';

export function TransferModal({ customerIds, onClose, onDone }: { customerIds: number[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const people = useSalespersons(true);
  const [target, setTarget] = useState<number | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TransferResult | null>(null);

  async function submit() {
    if (!target) {
      setError('请选择接收的销售');
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      const res = await api<TransferResult>('/api/customers/transfer', { method: 'POST', body: { customerIds, toSalespersonId: target } });
      await Promise.all([refreshCustomerData(qc), refreshNotifications(qc)]);
      toast(`已转移 ${res.transferred} 个客户`);
      onDone();
      if (res.skipped.length > 0) setResult(res);
      else onClose();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <Modal
        title="有几个客户没有转"
        onClose={onClose}
        footer={
          <button type="button" className="hc-btn hc-btn--primary" onClick={onClose}>
            知道了
          </button>
        }
      >
        <p>已转移 {result.transferred} 个客户，下面这些没有转：</p>
        <ul className="app-plain-list">
          {result.skipped.map((s) => (
            <li key={s.id}>
              <b>{s.name}</b>
              <span className="hc-cap"> · {s.reason}</span>
            </li>
          ))}
        </ul>
      </Modal>
    );
  }

  return (
    <Modal
      title={`转移 ${customerIds.length} 个客户`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="hc-btn hc-btn--primary" onClick={() => void submit()} disabled={busy}>
            {busy && <span className="hc-spinner" />}
            确认转移
          </button>
        </>
      }
    >
      <SelectField label="转给" required value={target ?? ''} onChange={(e) => setTarget(e.target.value ? Number(e.target.value) : null)} error={error}>
        <option value="">选择接收的销售</option>
        {(people.data ?? [])
          .filter((p) => p.active)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </SelectField>
      <div className="hc-alert hc-alert--neutral">
        <Icon name="alert" small />
        <span>原归属人的报备会显示“已转出”，时间线记一条“归属变更”，提醒从今天重新计时；转出、转入的销售各收到一条消息。有待裁定冲突单的客户会跳过。</span>
      </div>
    </Modal>
  );
}
