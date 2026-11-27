/**
 * 二次确认。普通确认（包括退出登录）用主按钮；删除类操作用红色按钮（样式规范）。
 */
import { useState, type ReactNode } from 'react';
import { messageOf } from '../api/client';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmText: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}

export function ConfirmDialog({ title, message, confirmText, danger = false, onConfirm, onClose }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      danger={danger}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className={danger ? 'hc-btn hc-btn--danger' : 'hc-btn hc-btn--primary'}
            onClick={() => void confirm()}
            disabled={busy}
          >
            {busy && <span className="hc-spinner" />}
            {confirmText}
          </button>
        </>
      }
    >
      <div>{message}</div>
      {error && <div className="hc-alert hc-alert--danger">{error}</div>}
    </Modal>
  );
}
