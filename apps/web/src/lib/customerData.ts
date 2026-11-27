/**
 * 改了客户或跟进之后要刷新的数据：列表、看板、按销售（都在 ['customers', …] 下面）、
 * 铃铛里的提醒，以及打开着的客户详情。
 */
import type { QueryClient } from '@tanstack/react-query';

export async function refreshCustomerData(qc: QueryClient, customerId?: number): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['customers'] }),
    qc.invalidateQueries({ queryKey: ['reminders'] }),
    qc.invalidateQueries({ queryKey: ['home'] }),
    // 冲突单列表和侧栏的待裁定数（报备撞单、裁定以后都会变）
    qc.invalidateQueries({ queryKey: ['cases'] }),
    customerId !== undefined ? qc.invalidateQueries({ queryKey: ['customer', customerId] }) : Promise.resolve(),
  ]);
}

/** 报备、转移之后，当事人会收到消息 */
export async function refreshNotifications(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: ['notifications'] });
}
