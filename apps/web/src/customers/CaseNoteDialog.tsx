/**
 * 当事销售在冲突单里写说明（规则文档 4.3、2.2）：待裁定期间可以写，主管理员裁定时会看到。
 * 只显示自己写过的说明，看不到对方是谁、写了什么（2.3）。
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CaseNotesResponse, MutationResult } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { formatDateTime } from '../lib/format';
import { Icon } from '../shell/Icon';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';

export function CaseNoteDialog({ caseId, customerName, onClose }: { caseId: number; customerName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const notes = useQuery({ queryKey: ['case-notes', caseId], queryFn: () => api<CaseNotesResponse>(`/api/cases/${caseId}/notes`) });
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canWrite = notes.data?.canWrite ?? false;

  async function submit() {
    if (!body.trim()) {
      setError('请写说明');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api<MutationResult>(`/api/cases/${caseId}/notes`, { method: 'POST', body: { body } });
      setBody('');
      await qc.invalidateQueries({ queryKey: ['case-notes', caseId] });
      toast('说明已提交给主管理员');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`「${customerName}」的冲突说明`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            关闭
          </button>
          {canWrite && (
            <button type="button" className="hc-btn hc-btn--primary" onClick={() => void submit()} disabled={busy}>
              {busy && <span className="hc-spinner" />}
              提交说明
            </button>
          )}
        </>
      }
    >
      <p>把你了解的情况写给主管理员，比如最早什么时候联系的客户、客户怎么说。主管理员裁定时会看到。</p>
      {notes.isPending ? (
        <span className="hc-spinner" />
      ) : (
        (notes.data?.notes.length ?? 0) > 0 && (
          <ul className="app-plain-list app-case-notes">
            {notes.data?.notes.map((n) => (
              <li key={n.id}>
                <span className="hc-cap">{formatDateTime(n.createdAt)} · 你写的</span>
                <div className="app-pre">{n.body}</div>
              </li>
            ))}
          </ul>
        )
      )}
      {canWrite ? (
        <div className="hc-field">
          <label className="hc-field__label" htmlFor="case-note">
            写一条说明
          </label>
          <textarea id="case-note" className="hc-textarea" value={body} maxLength={1000} onChange={(e) => setBody(e.target.value)} aria-invalid={error ? true : undefined} />
          {error && <span className="hc-field__error">{error}</span>}
        </div>
      ) : (
        !notes.isPending && (
          <div className="hc-alert hc-alert--neutral">
            <Icon name="check" small />
            <span>主管理员已经处理完这张冲突单，不能再写说明了。</span>
          </div>
        )
      )}
    </Modal>
  );
}
