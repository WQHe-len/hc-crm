/**
 * 右侧抽屉（设计规范 .hc-drawer）：浮在页面上，Esc 和点遮罩关闭；busy 时不能关。
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../shell/Icon';

export interface DrawerProps {
  title: ReactNode;
  /** 给读屏用的纯文字标题 */
  label: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
  headExtra?: ReactNode;
}

export function Drawer({ title, label, onClose, children, footer, busy = false, headExtra }: DrawerProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // 关闭前可能要先确认“放弃没保存的内容”，所以 Esc 每次都用最新的 onClose
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])')?.focus();
    const onKey = (e: KeyboardEvent) => {
      // 上面还开着弹窗时，Esc 先关弹窗
      if (e.key !== 'Escape' || busyRef.current || document.querySelector('.hc-modal-layer')) return;
      onCloseRef.current();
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
    <>
      <div className="hc-scrim" onMouseDown={() => !busy && onClose()} />
      <div ref={panelRef} className="hc-drawer" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-label={label}>
        <div className="hc-drawer__head">
          <div id={titleId} className="app-drawer-title">
            {title}
          </div>
          {headExtra}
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
        <div className="hc-drawer__body">{children}</div>
        {footer && <div className="hc-drawer__foot">{footer}</div>}
      </div>
    </>,
    document.body,
  );
}
