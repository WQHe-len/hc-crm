/** 改密码表单：首次登录的改密码页和侧栏的“修改密码”共用 */
import { useState, type FormEvent } from 'react';
import { changePasswordSchema, PASSWORD_RULE_TEXT } from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../api/client';
import { Icon } from '../shell/Icon';
import { PasswordField, zodFieldErrors } from '../ui/Field';

export function PasswordChangeForm({
  submitText,
  block = false,
  onDone,
  onCancel,
  onBusyChange,
}: {
  submitText: string;
  block?: boolean;
  onDone: () => void | Promise<void>;
  onCancel?: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  function setBusyBoth(value: boolean) {
    setBusy(value);
    onBusyChange?.(value);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const parsed = changePasswordSchema.safeParse({ currentPassword: current, newPassword: next });
    const fieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error.issues);
    if (!fieldErrors.newPassword && next !== confirm) fieldErrors.confirm = '两次输入的新密码不一样';
    setErrors(fieldErrors);
    if (!parsed.success || Object.keys(fieldErrors).length > 0) return;

    setBusyBoth(true);
    try {
      await api('/api/me/password', { method: 'POST', body: parsed.data });
      setBusyBoth(false);
      await onDone();
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusyBoth(false);
    }
  }

  return (
    <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
      <PasswordField
        label="当前密码"
        autoComplete="current-password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        error={errors.currentPassword}
      />
      <PasswordField
        label="新密码"
        autoComplete="new-password"
        help={`${PASSWORD_RULE_TEXT}，不能和当前密码相同`}
        value={next}
        onChange={(e) => setNext(e.target.value)}
        error={errors.newPassword}
      />
      <PasswordField
        label="再输一次新密码"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={errors.confirm}
      />
      {formError && (
        <div className="hc-alert hc-alert--danger" role="alert">
          <Icon name="alert" small />
          <span>{formError}</span>
        </div>
      )}
      <div className={block ? 'app-form-actions app-form-actions--block' : 'app-form-actions'}>
        {onCancel && (
          <button type="button" className="hc-btn hc-btn--text" onClick={onCancel} disabled={busy}>
            取消
          </button>
        )}
        <button type="submit" className={block ? 'hc-btn hc-btn--primary hc-btn--block' : 'hc-btn hc-btn--primary'} disabled={busy}>
          {busy && <span className="hc-spinner" />}
          {submitText}
        </button>
      </div>
    </form>
  );
}
