/** 常用的只读数据 */
import { useQuery } from '@tanstack/react-query';
import type { CasesSummary, NotificationsResponse, RemindersResponse, SalespersonOption, StatusRow } from '@hc/shared';
import { api } from './client';

/** 铃铛里的数据每两分钟刷新一次，切回窗口时也刷新 */
const BELL_REFRESH_MS = 120_000;

/** 超期和本周到期的客户（铃铛、“新增跟进”选客户时用） */
export function useReminders() {
  return useQuery({
    queryKey: ['reminders'],
    queryFn: () => api<RemindersResponse>('/api/reminders'),
    refetchInterval: BELL_REFRESH_MS,
  });
}

/** 侧栏“冲突裁定”上的待裁定数（只有主管理员有） */
export function useCasesSummary(enabled: boolean) {
  return useQuery({
    queryKey: ['cases', 'summary'],
    queryFn: () => api<CasesSummary>('/api/cases/summary'),
    enabled,
    refetchInterval: BELL_REFRESH_MS,
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<NotificationsResponse>('/api/notifications'),
    refetchInterval: BELL_REFRESH_MS,
  });
}

export function useStatuses() {
  return useQuery({ queryKey: ['statuses'], queryFn: () => api<StatusRow[]>('/api/statuses'), staleTime: 5 * 60_000 });
}

/** 销售名单（管理层、主管理员代报和筛选用） */
export function useSalespersons(enabled: boolean) {
  return useQuery({
    queryKey: ['salespersons'],
    queryFn: () => api<SalespersonOption[]>('/api/salespersons'),
    enabled,
    staleTime: 60_000,
  });
}
