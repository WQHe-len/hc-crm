/** 账号的新建、修改、重置密码弹窗 */
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  createUserSchema,
  PASSWORD_RULE_TEXT,
  resetPasswordSchema,
  ROLE_LABEL,
  type AccountRole,
  type AccountRow,
  type SalespersonRow,
} from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../../api/client';
import { Icon } from '../../shell/Icon';
import { PasswordField, SelectField, TextField, zodFieldErrors } from '../../ui/Field';
import { Modal } from '../../ui/Modal';
import { ADMIN_KEY, useAdminAction } from './useAdminAction';

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="hc-alert hc-alert--danger" role="alert">
      <Icon name="alert" small />
      <span>{message}</span>
    </div>
  );
}

function RolePicker({ value, onChange }: { value: AccountRole; onChange: (role: AccountRole) => void }) {
  return (
    <div className="hc-field">
      <span className="hc-field__label">角色</span>
      <div className="hc-seg app-seg-fit" role="group" aria-label="角色">
        {(['manager', 'sales'] as const).map((r) => (
          <button key={r} type="button" className="hc-seg__item" aria-pressed={value === r} onClick={() => onChange(r)}>
            {ROLE_LABEL[r]}
          </button>
        ))}
      </div>
      <span className="hc-field__help">
        {value === 'manager' ? '管理层能看全部客户、代销售报备、导入导出周报。' : '销售只能看到自己名下的客户，账号要绑定一个销售身份。'}
      </span>
    </div>
  );
}

/** 可以绑定的销售身份：在职、没有被别的账号绑定（当前账号自己绑定的除外） */
function SalespersonPicker({
  value,
  onChange,
  error,
  currentAccountId,
}: {
  value: number | null;
  onChange: (id: number | null) => void;
  error: string | undefined;
  currentAccountId?: number;
}) {
  const people = useQuery({
    queryKey: [...ADMIN_KEY, 'salespersons'],
    queryFn: () => api<SalespersonRow[]>('/api/admin/salespersons'),
  });
  const options = (people.data ?? []).filter((p) => p.active && (!p.account || p.account.id === currentAccountId));
  return (
    <SelectField
      label="销售身份"
      required
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
      error={error}
      help={options.length === 0 && !people.isPending ? '没有可以绑定的销售身份。先到“销售身份与简称”里新增。' : '名单里没有？先到“销售身份与简称”里新增。'}
    >
      <option value="">选择销售身份</option>
      {options.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </SelectField>
  );
}

export function CreateAccountModal({ onClose }: { onClose: () => void }) {
  const run = useAdminAction();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AccountRole>('sales');
  const [salespersonId, setSalespersonId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const input = { username, password, role, salespersonId: role === 'sales' ? salespersonId : null };
    const parsed = createUserSchema.safeParse(input);
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await run('/api/admin/users', 'POST', parsed.data, `账号 ${parsed.data.username} 已创建`);
      onClose();
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="新建账号" busy={busy} onClose={onClose}>
      <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField
          label="账号"
          required
          autoComplete="off"
          spellCheck={false}
          help="3–50 位，用来登录，不区分大小写"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={errors.username}
        />
        <PasswordField
          label="初始密码"
          required
          autoComplete="new-password"
          help={`${PASSWORD_RULE_TEXT}。用安全的方式告诉对方，对方第一次登录时要改成自己的密码。`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
        />
        <RolePicker value={role} onChange={setRole} />
        {role === 'sales' && <SalespersonPicker value={salespersonId} onChange={setSalespersonId} error={errors.salespersonId} />}
        <FormError message={formError} />
        <div className="app-form-actions">
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="hc-btn hc-btn--primary" disabled={busy}>
            {busy && <span className="hc-spinner" />}
            创建账号
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function EditAccountModal({ account, onClose }: { account: AccountRow; onClose: () => void }) {
  const run = useAdminAction();
  const [role, setRole] = useState<AccountRole>(account.role === 'sales' ? 'sales' : 'manager');
  const [salespersonId, setSalespersonId] = useState<number | null>(account.salesperson?.id ?? null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    if (role === 'sales' && !salespersonId) {
      setErrors({ salespersonId: '销售账号要绑定一个销售身份' });
      return;
    }
    const body: Record<string, unknown> = {};
    if (role !== account.role) body.role = role;
    if (role === 'sales' && salespersonId !== (account.salesperson?.id ?? null)) body.salespersonId = salespersonId;
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await run(`/api/admin/users/${account.id}`, 'PATCH', body, `账号 ${account.username} 已修改`);
      onClose();
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`修改账号 ${account.username}`} busy={busy} onClose={onClose}>
      <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField label="账号" value={account.username} readOnly />
        <RolePicker value={role} onChange={setRole} />
        {role === 'sales' && (
          <SalespersonPicker value={salespersonId} onChange={setSalespersonId} error={errors.salespersonId} currentAccountId={account.id} />
        )}
        <div className="hc-alert hc-alert--neutral">
          <Icon name="alert" small />
          <span>改了角色或销售身份后，这个账号现在的登录会失效，需要重新登录。</span>
        </div>
        <FormError message={formError} />
        <div className="app-form-actions">
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="hc-btn hc-btn--primary" disabled={busy}>
            {busy && <span className="hc-spinner" />}
            保存修改
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ResetPasswordModal({ account, onClose }: { account: AccountRow; onClose: () => void }) {
  const run = useAdminAction();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const parsed = resetPasswordSchema.safeParse({ password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      await run(`/api/admin/users/${account.id}/reset-password`, 'POST', parsed.data, `${account.username} 的密码已重置`);
      onClose();
    } catch (err) {
      setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`重置 ${account.username} 的密码`} busy={busy} onClose={onClose}>
      <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
        <p>重置后，{account.username} 现在的登录会失效；下次登录时要改成自己的密码。</p>
        <PasswordField
          label="新的初始密码"
          required
          autoComplete="new-password"
          help={`${PASSWORD_RULE_TEXT}。用安全的方式告诉对方。`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={error}
        />
        <FormError message={formError} />
        <div className="app-form-actions">
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="hc-btn hc-btn--primary" disabled={busy}>
            {busy && <span className="hc-spinner" />}
            重置密码
          </button>
        </div>
      </form>
    </Modal>
  );
}
