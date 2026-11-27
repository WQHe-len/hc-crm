/**
 * 弹窗（设计规范 .hc-modal）：Esc 和点遮罩关闭，打开时焦点落到第一个输入框，关闭后还给原来的位置。
 * busy 时（正在提交）不能关闭，免得请求发出去了界面却没了。
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../shell/Icon';

export interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  danger?: boolean;
  wide?: boolean;
  busy?: boolean;
}

export function Modal({ title, onClose, children, footer, danger = false, wide = false, busy = false }: ModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panelRef.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
    // 只在打开时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      className="hc-modal-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div ref={panelRef} className={wide ? 'hc-modal hc-modal--wide' : 'hc-modal'} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={danger ? 'hc-modal__head hc-modal__head--danger' : 'hc-modal__head'}>
          {danger && <Icon name="alert" />}
          <h3 id={titleId}>{title}</h3>
          <button
            type="button"
            data-close
            className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm app-modal-close"
            aria-label="关闭"
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="x" small />
          </button>
        </div>
        <div className="hc-modal__body">{children}</div>
        {footer && <div className="hc-modal__foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
