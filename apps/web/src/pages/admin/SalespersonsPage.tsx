/** 系统管理 · 销售身份与简称（规则文档 3.2、6.6、D11） */
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createAliasSchema, createSalespersonSchema, type SalespersonRow } from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../../api/client';
import { Icon } from '../../shell/Icon';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { TextField } from '../../ui/Field';
import { Modal } from '../../ui/Modal';
import { ADMIN_KEY, useAdminAction } from './useAdminAction';

type Dialog =
  | { kind: 'create' }
  | { kind: 'rename' | 'alias' | 'toggle'; person: SalespersonRow }
  | { kind: 'removeAlias'; person: SalespersonRow; alias: { id: number; alias: string } };

/** 只有一个输入框的弹窗：新增销售、改名、加简称 */
function SingleFieldModal({
  title,
  label,
  help,
  initial = '',
  submitText,
  validate,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  help: string;
  initial?: string;
  submitText: string;
  validate: (value: string) => string | undefined;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const problem = validate(value);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      const fields = Object.values(fieldErrorsOf(err));
      if (fields[0]) setError(fields[0]);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={title} busy={busy} onClose={onClose}>
      <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField label={label} required autoComplete="off" help={help} value={value} onChange={(e) => setValue(e.target.value)} error={error} />
        {formError && (
          <div className="hc-alert hc-alert--danger" role="alert">
            <Icon name="alert" small />
            <span>{formError}</span>
          </div>
        )}
        <div className="app-form-actions">
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="hc-btn hc-btn--primary" disabled={busy}>
            {busy && <span className="hc-spinner" />}
            {submitText}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const nameProblem = (value: string) => {
  const parsed = createSalespersonSchema.safeParse({ name: value });
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
};
const aliasProblem = (value: string) => {
  const parsed = createAliasSchema.safeParse({ alias: value });
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
};

export function SalespersonsPage() {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const run = useAdminAction();
  const people = useQuery({
    queryKey: [...ADMIN_KEY, 'salespersons'],
    queryFn: () => api<SalespersonRow[]>('/api/admin/salespersons'),
  });
  const rows = people.data ?? [];

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">销售身份与简称</h1>
          <p className="hc-cap">客户归属记在销售身份上，换账号不影响归属；简称用来在导入周报时认人。</p>
        </div>
        <div className="app-page__actions">
          <button type="button" className="hc-btn hc-btn--primary" onClick={() => setDialog({ kind: 'create' })}>
            <Icon name="plus" small />
            新增销售
          </button>
        </div>
      </div>

      {people.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : people.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">名单没读出来</span>
          <span className="hc-cap">{people.error.message}</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="users" />
          </span>
          <span className="hc-empty__title">还没有销售身份</span>
          <span className="hc-cap">先新增销售，再给销售建账号、把客户报到他们名下。</span>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>姓名</th>
                <th>状态</th>
                <th>简称</th>
                <th className="is-num">名下客户</th>
                <th>绑定账号</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <b>{p.name}</b>
                  </td>
                  <td>
                    {p.active ? (
                      <span className="hc-badge hc-badge--success">在职</span>
                    ) : (
                      <span className="hc-badge hc-badge--neutral">离职</span>
                    )}
                  </td>
                  <td>
                    <div className="app-chips">
                      {p.aliases.map((a) => (
                        <span key={a.id} className="hc-badge hc-badge--outline">
                          {a.alias}
                          <button
                            type="button"
                            className="app-chip-x"
                            aria-label={`删除简称 ${a.alias}`}
                            onClick={() => setDialog({ kind: 'removeAlias', person: p, alias: a })}
                          >
                            <Icon name="x" small />
                          </button>
                        </span>
                      ))}
                      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'alias', person: p })}>
                        <Icon name="plus" small />
                        简称
                      </button>
                    </div>
                  </td>
                  <td className="is-num">{p.customerCount}</td>
                  <td>{p.account?.username ?? '—'}</td>
                  <td>
                    <div className="app-row-actions">
                      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'rename', person: p })}>
                        改名
                      </button>
                      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'toggle', person: p })}>
                        {p.active ? '设为离职' : '恢复在职'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog?.kind === 'create' && (
        <SingleFieldModal
          title="新增销售"
          label="姓名"
          help="真实姓名，全库唯一，最多 30 个字"
          submitText="新增"
          validate={nameProblem}
          onSubmit={(name) => run('/api/admin/salespersons', 'POST', { name }, `已新增销售 ${name}`)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && (
        <SingleFieldModal
          title={`给 ${dialog.person.name} 改名`}
          label="姓名"
          help="改名不影响名下客户和绑定的账号"
          initial={dialog.person.name}
          submitText="保存"
          validate={nameProblem}
          onSubmit={(name) => run(`/api/admin/salespersons/${dialog.person.id}`, 'PATCH', { name }, `已改名为 ${name}`)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'alias' && (
        <SingleFieldModal
          title={`给 ${dialog.person.name} 加简称`}
          label="简称"
          help="比如周报里写的“海潮”。简称全库唯一，不能和别人的姓名重复。"
          submitText="添加"
          validate={aliasProblem}
          onSubmit={(alias) =>
            run(`/api/admin/salespersons/${dialog.person.id}/aliases`, 'POST', { alias }, `已添加简称 ${alias}`)
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'removeAlias' && (
        <ConfirmDialog
          danger
          title={`删除简称“${dialog.alias.alias}”？`}
          message={`以后导入周报时，写着“${dialog.alias.alias}”的行不会再自动认成 ${dialog.person.name}。`}
          confirmText="删除"
          onConfirm={() =>
            run(`/api/admin/salespersons/${dialog.person.id}/aliases/${dialog.alias.id}`, 'DELETE', undefined, `已删除简称 ${dialog.alias.alias}`)
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'toggle' && (
        <ConfirmDialog
          title={dialog.person.active ? `把 ${dialog.person.name} 设为离职？` : `恢复 ${dialog.person.name} 在职？`}
          message={
            dialog.person.active
              ? '离职后不能再被选为客户的归属人，也不能绑定新账号。名下还有客户的话，要先在客户页转给别人。'
              : '恢复后可以重新被选为客户的归属人。'
          }
          confirmText={dialog.person.active ? '设为离职' : '恢复在职'}
          onConfirm={() =>
            run(
              `/api/admin/salespersons/${dialog.person.id}`,
              'PATCH',
              { active: !dialog.person.active },
              `${dialog.person.name} 已${dialog.person.active ? '设为离职' : '恢复在职'}`,
            )
          }
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
