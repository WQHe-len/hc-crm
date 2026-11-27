/** 系统管理 · 账号（规则文档 2.4、6.6） */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ROLE_LABEL, type AccountRow, type Role } from '@hc/shared';
import { api } from '../../api/client';
import { formatDate, formatDateTime } from '../../lib/format';
import { Icon, type IconName } from '../../shell/Icon';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { CreateAccountModal, EditAccountModal, ResetPasswordModal } from './AccountModals';
import { ADMIN_KEY, useAdminAction } from './useAdminAction';

type Filter = 'all' | 'active' | 'disabled';
type Dialog =
  | { kind: 'create' }
  | { kind: 'edit' | 'reset' | 'toggle' | 'delete' | 'restore' | 'purge'; account: AccountRow };

const ROLE_ICON: Record<Role, IconName> = { super_admin: 'shield', manager: 'briefcase', sales: 'user' };

function RoleBadge({ role }: { role: Role }) {
  return (
    <span className="hc-badge hc-badge--outline">
      <Icon name={ROLE_ICON[role]} small />
      {ROLE_LABEL[role]}
    </span>
  );
}

function useAccounts(trash: boolean) {
  return useQuery({
    queryKey: [...ADMIN_KEY, 'users', trash],
    queryFn: () => api<AccountRow[]>(`/api/admin/users${trash ? '?trash=1' : ''}`),
  });
}

export function AccountsPage() {
  const [trash, setTrash] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const run = useAdminAction();
  const active = useAccounts(false);
  const trashed = useAccounts(true);
  const list = trash ? trashed : active;

  const all = active.data ?? [];
  const counts = { all: all.length, active: all.filter((a) => a.active).length, disabled: all.filter((a) => !a.active).length };
  const rows = trash ? (trashed.data ?? []) : all.filter((a) => (filter === 'all' ? true : filter === 'active' ? a.active : !a.active));

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">{trash ? '账号回收站' : '账号'}</h1>
          <p className="hc-cap">
            {trash
              ? '删除的账号保留 30 天，到期自动彻底删除；审计记录始终保留。'
              : `共 ${counts.all} 个账号 · 启用 ${counts.active} · 已停用 ${counts.disabled}`}
          </p>
        </div>
        <div className="app-page__actions">
          {!trash && (
            <div className="hc-seg" role="group" aria-label="按状态筛选">
              {(
                [
                  ['all', `全部 ${counts.all}`],
                  ['active', `启用 ${counts.active}`],
                  ['disabled', `已停用 ${counts.disabled}`],
                ] as const
              ).map(([key, label]) => (
                <button key={key} type="button" className="hc-seg__item" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {trash ? (
            <button type="button" className="hc-btn hc-btn--secondary" onClick={() => setTrash(false)}>
              返回账号列表
            </button>
          ) : (
            <button type="button" className="hc-btn hc-btn--secondary" onClick={() => setTrash(true)}>
              <Icon name="trash" small />
              账号回收站 {trashed.data ? trashed.data.length : ''}
            </button>
          )}
          {!trash && (
            <button type="button" className="hc-btn hc-btn--primary" onClick={() => setDialog({ kind: 'create' })}>
              <Icon name="plus" small />
              新建账号
            </button>
          )}
        </div>
      </div>

      {list.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : list.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">账号列表没读出来</span>
          <span className="hc-cap">{list.error.message}</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="user" />
          </span>
          <span className="hc-empty__title">{trash ? '回收站是空的' : '没有符合条件的账号'}</span>
        </div>
      ) : trash ? (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>账号</th>
                <th>角色</th>
                <th>销售身份</th>
                <th>删除时间</th>
                <th>剩余</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <b>{a.username}</b>
                  </td>
                  <td>
                    <RoleBadge role={a.role} />
                  </td>
                  <td>{a.salesperson?.name ?? '—'}</td>
                  <td>{formatDateTime(a.deletedAt)}</td>
                  <td>{a.daysLeft} 天</td>
                  <td>
                    <div className="app-row-actions">
                      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'restore', account: a })}>
                        <Icon name="restore" small />
                        恢复
                      </button>
                      <button
                        type="button"
                        className="hc-btn hc-btn--text hc-btn--sm hc-btn--danger-text"
                        onClick={() => setDialog({ kind: 'purge', account: a })}
                      >
                        彻底删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>账号</th>
                <th>角色</th>
                <th>状态</th>
                <th>销售身份</th>
                <th>最近登录</th>
                <th className="hc-hide-narrow">创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="app-cell-inline">
                      <b>{a.username}</b>
                      {a.mustChangePassword && <span className="hc-badge hc-badge--warning">待改初始密码</span>}
                    </div>
                  </td>
                  <td>
                    <RoleBadge role={a.role} />
                  </td>
                  <td>
                    {a.active ? (
                      <span className="hc-badge hc-badge--success">
                        <Icon name="check" small />
                        启用
                      </span>
                    ) : (
                      <span className="hc-badge hc-badge--neutral">已停用</span>
                    )}
                  </td>
                  <td>{a.salesperson?.name ?? '—'}</td>
                  <td>{formatDateTime(a.lastLoginAt)}</td>
                  <td className="hc-hide-narrow">{formatDate(a.createdAt)}</td>
                  <td>
                    {a.protected ? (
                      <span className="hc-badge hc-badge--outline">
                        <Icon name="shield" small />
                        受保护
                      </span>
                    ) : (
                      <div className="app-row-actions">
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'edit', account: a })}>
                          修改
                        </button>
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'reset', account: a })}>
                          重置密码
                        </button>
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'toggle', account: a })}>
                          {a.active ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="hc-btn hc-btn--text hc-btn--sm hc-btn--danger-text"
                          onClick={() => setDialog({ kind: 'delete', account: a })}
                        >
                          删除
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!trash && all.some((a) => a.protected) && (
        <p className="hc-cap">主管理员账号受保护，不能停用、改角色或删除，只能在服务器上用命令行重置密码。</p>
      )}

      {dialog?.kind === 'create' && <CreateAccountModal onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <EditAccountModal account={dialog.account} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'reset' && <ResetPasswordModal account={dialog.account} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'toggle' && (
        <ConfirmDialog
          title={`${dialog.account.active ? '停用' : '启用'}账号 ${dialog.account.username}？`}
          message={
            dialog.account.active
              ? '停用后这个账号不能登录，现在的登录也会立即失效。随时可以重新启用。'
              : '启用后，对方可以用原来的密码登录。'
          }
          confirmText={dialog.account.active ? '停用' : '启用'}
          onConfirm={() =>
            run(
              `/api/admin/users/${dialog.account.id}`,
              'PATCH',
              { active: !dialog.account.active },
              `账号 ${dialog.account.username} 已${dialog.account.active ? '停用' : '启用'}`,
            )
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          danger
          title={`删除账号 ${dialog.account.username}？`}
          message="账号会移到账号回收站，30 天内可以恢复，到期后自动彻底删除。审计记录会保留。"
          confirmText="删除"
          onConfirm={() => run(`/api/admin/users/${dialog.account.id}`, 'DELETE', undefined, `账号 ${dialog.account.username} 已移到回收站`)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'restore' && (
        <ConfirmDialog
          title={`恢复账号 ${dialog.account.username}？`}
          message="恢复后，账号保持删除前的启用或停用状态。"
          confirmText="恢复"
          onConfirm={() => run(`/api/admin/users/${dialog.account.id}/restore`, 'POST', {}, `账号 ${dialog.account.username} 已恢复`)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'purge' && (
        <ConfirmDialog
          danger
          title={`彻底删除账号 ${dialog.account.username}？`}
          message="彻底删除后不能恢复。这个账号的审计记录会保留，写过的跟进只留姓名。"
          confirmText="彻底删除"
          onConfirm={() => run(`/api/admin/users/${dialog.account.id}/purge`, 'DELETE', undefined, `账号 ${dialog.account.username} 已彻底删除`)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
