import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { loginSchema, type MeResponse } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { Icon } from '../shell/Icon';
import { PasswordField, TextField, zodFieldErrors } from '../ui/Field';
import { ME_KEY } from './AuthGate';

export function LoginPage() {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const parsed = loginSchema.safeParse({ username, password });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const me = await api<MeResponse>('/api/auth/login', { method: 'POST', body: parsed.data });
      setPassword('');
      // 登录失效后换了人登录：上一个人的客户、提醒、消息都不能再显示出来
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
      qc.setQueryData(ME_KEY, me);
    } catch (err) {
      setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <main className="hc-auth">
      <form className="hc-auth__card" onSubmit={(e) => void submit(e)} noValidate>
        <div className="app-auth-brand">
          <img src="/hc-logo.png" alt="" width={56} height={56} />
          <h1 className="hc-title-page">桦澄传媒CRM系统</h1>
          <p className="hc-cap">用工作台账号登录</p>
        </div>
        <TextField
          label="账号"
          name="username"
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={errors.username}
        />
        <PasswordField
          label="密码"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
        />
        {formError && (
          <div className="hc-alert hc-alert--danger" role="alert">
            <Icon name="alert" small />
            <span>{formError}</span>
          </div>
        )}
        <button type="submit" className="hc-btn hc-btn--primary hc-btn--block" disabled={busy}>
          {busy && <span className="hc-spinner" />}
          {busy ? '正在登录' : '登录'}
        </button>
        <p className="hc-cap app-auth-note">账号由主管理员统一创建。需要开通账号或重置密码，请联系主管理员。</p>
      </form>
    </main>
  );
}
