/**
 * 系统管理 · 审计日志（规则文档第 11 节）：按人、操作类型、关键词、时间筛选，也可以切换成“按使用段”（一次登录一组）。
 * 导出 CSV 不限条数（导出本身也记一条审计）。系统不提供修改或删除日志的入口。
 */
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { AUDIT_ACTION_LABEL, ROLE_LABEL, describeAuditDetail, type AuditListResponse, type AuditSessionsResponse, type AuditUserOption, type Role } from '@hc/shared';
import { api, downloadFile, messageOf } from '../../api/client';
import { useStatuses } from '../../api/hooks';
import { formatDateTime } from '../../lib/format';
import { useDebounced } from '../../lib/useDebounced';
import { currentSearchParams } from '../../lib/urlParams';
import { Icon } from '../../shell/Icon';
import { useToast } from '../../ui/Toast';
import { ADMIN_KEY } from './useAdminAction';

const PARAM_MAP = { user: 'userId', action: 'action', q: 'q', from: 'from', to: 'to', failed: 'success', session: 'sessionId', page: 'page' } as const;

function apiQuery(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const [short, name] of Object.entries(PARAM_MAP)) {
    const v = params.get(short);
    if (!v) continue;
    out.set(name, short === 'failed' ? '0' : v);
  }
  return out.toString();
}

const actionLabel = (a: string) => AUDIT_ACTION_LABEL[a as keyof typeof AUDIT_ACTION_LABEL] ?? a;
const roleLabel = (r: string | null) => (r && r in ROLE_LABEL ? ROLE_LABEL[r as Role] : (r ?? ''));

function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav className="hc-pagination" aria-label="翻页">
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="上一页">
        ‹
      </button>
      <span className="hc-cap">
        第 {page} / {pages} 页
      </span>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="下一页">
        ›
      </button>
    </nav>
  );
}

export function AuditPage() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'sessions' && !params.get('session') ? 'sessions' : 'events';
  const [text, setText] = useState(params.get('q') ?? '');
  const q = useDebounced(text.trim(), 400);
  const [exporting, setExporting] = useState(false);

  function update(changes: Record<string, string | null>, resetPage = true) {
    const next = currentSearchParams();
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    if (resetPage) next.delete('page');
    setParams(next);
  }

  useEffect(() => {
    if (q !== (params.get('q') ?? '')) update({ q: q || null });
    // 只在防抖后的关键词变化时同步到网址
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const query = apiQuery(params);
  const statuses = useStatuses();
  const statusLabel = (key: string) => statuses.data?.find((s) => s.key === key)?.label ?? key;
  const users = useQuery({ queryKey: [...ADMIN_KEY, 'audit-users'], queryFn: () => api<AuditUserOption[]>('/api/admin/audit/users') });
  const events = useQuery({
    queryKey: [...ADMIN_KEY, 'audit', query],
    queryFn: () => api<AuditListResponse>(`/api/admin/audit${query ? `?${query}` : ''}`),
    enabled: view === 'events',
    placeholderData: keepPreviousData,
  });
  const sessions = useQuery({
    queryKey: [...ADMIN_KEY, 'audit-sessions', query],
    queryFn: () => api<AuditSessionsResponse>(`/api/admin/audit/sessions${query ? `?${query}` : ''}`),
    enabled: view === 'sessions',
    placeholderData: keepPreviousData,
  });

  async function exportCsv() {
    setExporting(true);
    try {
      const exportQuery = apiQuery(new URLSearchParams([...params.entries()].filter(([k]) => k !== 'page')));
      await downloadFile(`/api/admin/audit/export${exportQuery ? `?${exportQuery}` : ''}`);
    } catch (err) {
      toast(messageOf(err), { error: true });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">审计日志</h1>
          <p className="hc-cap">谁在什么时候做了什么。查看和搜索记录保留 180 天，其余操作长期保留；日志不能修改或删除，删掉的账号日志也还在。</p>
        </div>
        <div className="app-page__actions">
          <button type="button" className="hc-btn hc-btn--secondary" onClick={() => void exportCsv()} disabled={exporting}>
            {exporting ? <span className="hc-spinner" /> : <Icon name="arrowRight" small />}
            按当前筛选导出 CSV
          </button>
        </div>
      </div>

      <div className="app-filters" role="group" aria-label="筛选">
        <div className="hc-seg" role="group" aria-label="查看方式">
          <button type="button" className="hc-seg__item" aria-pressed={view === 'events'} onClick={() => update({ view: null, session: null })}>
            按时间
          </button>
          <button type="button" className="hc-seg__item" aria-pressed={view === 'sessions'} onClick={() => update({ view: 'sessions', session: null })}>
            按使用段
          </button>
        </div>
        <div className="hc-input hc-input--sm app-filter-select">
          <select aria-label="操作人" value={params.get('user') ?? ''} onChange={(e) => update({ user: e.target.value })}>
            <option value="">全部操作人</option>
            {(users.data ?? []).map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.username}
              </option>
            ))}
          </select>
          <Icon name="chevronDown" small />
        </div>
        <div className="hc-input hc-input--sm app-filter-select">
          <select aria-label="操作类型" value={params.get('action') ?? ''} onChange={(e) => update({ action: e.target.value })}>
            <option value="">全部操作</option>
            {Object.entries(AUDIT_ACTION_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <Icon name="chevronDown" small />
        </div>
        <label className="hc-search hc-search--sm">
          <Icon name="search" small />
          <input type="search" placeholder="对象名称、用户名、详情" aria-label="关键词" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <span className="app-row-actions">
          <div className="hc-input hc-input--sm app-date">
            <input type="date" aria-label="开始日期" value={params.get('from') ?? ''} onChange={(e) => update({ from: e.target.value })} />
          </div>
          <span className="hc-cap">至</span>
          <div className="hc-input hc-input--sm app-date">
            <input type="date" aria-label="结束日期" value={params.get('to') ?? ''} onChange={(e) => update({ to: e.target.value })} />
          </div>
        </span>
        <label className="hc-checkbox">
          <input type="checkbox" checked={params.get('failed') === '1'} onChange={(e) => update({ failed: e.target.checked ? '1' : null })} />
          只看失败
        </label>
        {params.get('session') && (
          <span className="hc-badge hc-badge--outline">
            只看这一段：{params.get('session')?.slice(0, 8)}
            <button type="button" className="app-chip-x" aria-label="清除使用段筛选" onClick={() => update({ session: null, view: 'sessions' })}>
              <Icon name="x" small />
            </button>
          </span>
        )}
      </div>

      {view === 'events' ? (
        events.isPending ? (
          <div className="hc-empty">
            <span className="hc-spinner" />
          </div>
        ) : events.isError ? (
          <div className="hc-empty hc-empty--error">
            <span className="hc-empty__icon">!</span>
            <span className="hc-empty__title">{events.error.message}</span>
          </div>
        ) : events.data.items.length === 0 ? (
          <div className="hc-empty">
            <span className="hc-empty__title">没有符合条件的记录</span>
          </div>
        ) : (
          <>
            <p className="hc-cap">共 {events.data.total} 条</p>
            <div className="hc-table-wrap">
              <table className="hc-table hc-table--compact app-table--static app-audit-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>操作人</th>
                    <th>操作</th>
                    <th>对象</th>
                    <th>详情</th>
                    <th>结果</th>
                    <th>IP</th>
                  </tr>
                </thead>
                <tbody>
                  {events.data.items.map((e) => {
                    const detail = describeAuditDetail(e.action, e.detail, { statusLabel });
                    return (
                      <tr key={e.id}>
                        <td>{formatDateTime(e.at)}</td>
                        <td>
                          {e.username ?? '系统'}
                          {e.role && <span className="hc-cap">（{roleLabel(e.role)}）</span>}
                        </td>
                        <td>{actionLabel(e.action)}</td>
                        <td>{e.objectName ?? '—'}</td>
                        <td className="is-muted" title={detail}>
                          {detail || '—'}
                        </td>
                        <td>{e.success ? <span className="hc-cap">成功</span> : <span className="hc-badge hc-badge--danger">失败</span>}</td>
                        <td className="is-muted">{e.ip ?? ''}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager page={events.data.page} total={events.data.total} pageSize={events.data.pageSize} onPage={(p) => update({ page: String(p) }, false)} />
          </>
        )
      ) : sessions.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : sessions.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{sessions.error.message}</span>
        </div>
      ) : sessions.data.items.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__title">没有符合条件的使用段</span>
        </div>
      ) : (
        <>
          <p className="hc-cap">共 {sessions.data.total} 段（一次登录算一段），点一段看里面的每一条操作</p>
          <div className="app-sessions">
            {sessions.data.items.map((s) => (
              <button key={s.sessionId} type="button" className="app-session" onClick={() => update({ session: s.sessionId, view: null })}>
                <span className="app-session__who">
                  <b>{s.username ?? '—'}</b>
                  <span className="hc-cap">{roleLabel(s.role)}</span>
                </span>
                <span className="hc-cap">
                  {formatDateTime(s.startedAt)} ~ {formatDateTime(s.endedAt)}
                  {s.ip ? ` · ${s.ip}` : ''}
                </span>
                <span className="app-chips">
                  <span className="hc-badge hc-badge--neutral">{s.count} 次操作</span>
                  {s.topActions.map((a) => (
                    <span key={a.action} className="hc-badge hc-badge--outline">
                      {actionLabel(a.action)} {a.count}
                    </span>
                  ))}
                </span>
              </button>
            ))}
          </div>
          <Pager page={sessions.data.page} total={sessions.data.total} pageSize={sessions.data.pageSize} onPage={(p) => update({ page: String(p) }, false)} />
        </>
      )}
    </div>
  );
}
