/**
 * 筛选行右边的“导出”（规则文档 12 节、D12）：都按当前筛选、当前账号能看到的范围（销售只导本人的）。
 * 客户列表 xlsx / csv、跟进明细、导出周报（每个客户一行、每周一列）。导出会写审计。
 */
import { useEffect, useRef, useState } from 'react';
import { downloadFile, messageOf } from '../api/client';
import { Icon } from '../shell/Icon';
import { useToast } from '../ui/Toast';
import { filterApiQuery } from './filters';

export function ExportMenu({ params }: { params: URLSearchParams }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const query = filterApiQuery(params, { paging: true });
  const join = (path: string, extra: string) => `${path}?${[query, extra].filter(Boolean).join('&')}`;

  async function run(path: string) {
    setOpen(false);
    setBusy(true);
    try {
      await downloadFile(path);
    } catch (err) {
      toast(messageOf(err), { error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={wrapRef} className="app-menu-wrap">
      <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((v) => !v)}>
        {busy ? <span className="hc-spinner" /> : <Icon name="arrowRight" small />}
        导出
        <Icon name="chevronDown" small />
      </button>
      {open && (
        <div className="hc-menu app-menu-list" role="menu">
          <button type="button" role="menuitem" className="hc-menu__item" onClick={() => void run(join('/api/export/customers', 'format=xlsx'))}>
            当前筛选的客户（Excel）
          </button>
          <button type="button" role="menuitem" className="hc-menu__item" onClick={() => void run(join('/api/export/customers', 'format=csv'))}>
            当前筛选的客户（CSV）
          </button>
          <hr className="hc-menu__sep" />
          <button type="button" role="menuitem" className="hc-menu__item" onClick={() => void run(join('/api/export/followups', 'format=xlsx'))}>
            跟进明细（Excel）
          </button>
          <button type="button" role="menuitem" className="hc-menu__item" onClick={() => void run(join('/api/export/weekly', 'weeks=8'))}>
            导出周报（近 8 周）
          </button>
        </div>
      )}
    </div>
  );
}

/** 导出周报按钮（首页“本周跟进”右上角） */
export function ExportWeeklyButton() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="hc-btn hc-btn--secondary hc-btn--sm"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        downloadFile('/api/export/weekly?weeks=8')
          .catch((err) => toast(messageOf(err), { error: true }))
          .finally(() => setBusy(false));
      }}
    >
      {busy ? <span className="hc-spinner" /> : <Icon name="arrowRight" small />}
      导出周报
    </button>
  );
}
