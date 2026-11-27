/** 当前登录的人（来自 /api/me） */
import { ROLE_LABEL, type Role } from '@hc/shared';
import { useMe } from '../auth/AuthGate';

export interface CurrentUser {
  id: number;
  username: string;
  role: Role;
  roleLabel: string;
  /** 绑定的销售身份（只有销售有） */
  salesperson: string | null;
}

export function useCurrentUser(): CurrentUser {
  const me = useMe();
  return {
    id: me.id,
    username: me.username,
    role: me.role,
    roleLabel: ROLE_LABEL[me.role],
    salesperson: me.salesperson?.name ?? null,
  };
}
