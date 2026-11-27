/** 系统管理里的修改操作：调接口 → 刷新列表 → 提示结果（有提醒时额外提示） */
import { useQueryClient } from '@tanstack/react-query';
import type { MutationResult } from '@hc/shared';
import { api } from '../../api/client';
import { useToast } from '../../ui/Toast';

export const ADMIN_KEY = ['admin'] as const;

export function useAdminAction() {
  const qc = useQueryClient();
  const toast = useToast();
  return async function run(
    path: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body: unknown,
    successMessage: string,
  ): Promise<void> {
    const res = await api<MutationResult>(path, { method, body });
    await qc.invalidateQueries({ queryKey: ADMIN_KEY });
    toast(successMessage);
    if (res?.warning) toast(res.warning, { error: true });
  };
}
