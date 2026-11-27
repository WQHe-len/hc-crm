/** 首次登录、或密码被主管理员重置后：先改密码才能进工作台（规则文档 2.4） */
import { useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@hc/shared';
import { ME_KEY, useLogout } from './AuthGate';
import { PasswordChangeForm } from './PasswordChangeForm';

export function ForcePasswordChange({ me }: { me: MeResponse }) {
  const qc = useQueryClient();
  const logout = useLogout();
  return (
    <main className="hc-auth">
      <div className="hc-auth__card">
        <div className="app-auth-brand">
          <img src="/hc-logo.png" alt="" width={56} height={56} />
          <h1 className="hc-title-page">先改一下密码</h1>
          <p className="hc-cap">
            {me.username}，这是你第一次登录，或者密码刚被主管理员重置过。改成只有你自己知道的密码，就可以继续使用。
          </p>
        </div>
        <PasswordChangeForm
          submitText="保存新密码"
          block
          onDone={async () => {
            await qc.invalidateQueries({ queryKey: ME_KEY });
          }}
        />
        <button type="button" className="hc-btn hc-btn--text" onClick={() => void logout()}>
          退出登录
        </button>
      </div>
    </main>
  );
}
