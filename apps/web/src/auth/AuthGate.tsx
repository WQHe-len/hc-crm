/**
 * 登录守卫：没登录显示登录页；必须改初始密码时只显示改密码页；其余情况进入工作台。
 * 任何接口返回“登录失效”或“必须改密码”，都会让这里重新读取当前账号。
 */
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@hc/shared';
import { api, ApiError, onAuthChange } from '../api/client';
import { ForcePasswordChange } from './ForcePasswordChange';
import { LoginPage } from './LoginPage';

export const ME_KEY = ['me'] as const;

const MeContext = createContext<MeResponse | null>(null);

export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: () => api<MeResponse>('/api/me'),
    retry: false,
    staleTime: 5 * 60_000,
  });

  useEffect(
    () =>
      onAuthChange(() => {
        // 已经在读的时候不打断它：好几个请求同时报“登录失效”，只读一次当前账号
        void qc.invalidateQueries({ queryKey: ME_KEY }, { cancelRefetch: false });
      }),
    [qc],
  );

  if (me.isPending) {
    return (
      <div className="app-splash" aria-busy="true" aria-label="正在加载">
        <span className="hc-spinner" />
      </div>
    );
  }
  if (me.isError) {
    if (me.error instanceof ApiError && me.error.status === 401) return <LoginPage />;
    return (
      <main className="hc-auth">
        <div className="hc-auth__card">
          <div className="hc-empty hc-empty--error">
            <span className="hc-empty__icon">!</span>
            <span className="hc-empty__title">打不开工作台</span>
            <span className="hc-cap">{me.error.message}</span>
          </div>
          <button type="button" className="hc-btn hc-btn--primary hc-btn--block" onClick={() => void me.refetch()}>
            重试
          </button>
        </div>
      </main>
    );
  }
  if (me.data.mustChangePassword) return <ForcePasswordChange me={me.data} />;
  return <MeContext.Provider value={me.data}>{children}</MeContext.Provider>;
}

export function useMe(): MeResponse {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe 只能在登录后的页面里用');
  return me;
}

/** 退出登录：吊销会话，清掉上一个人的所有缓存数据，回到登录页 */
export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // 会话已经失效也继续清理
    }
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
    await qc.resetQueries({ queryKey: ME_KEY });
  };
}
