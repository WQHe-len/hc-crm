/**
 * 看板和按销售（规则文档 6.3、第 7 节）。两者和列表共用同一份筛选（filterCustomers），数字口径一致。
 */
import { asc } from 'drizzle-orm';
import {
  NEW_CUSTOMER_STATUS,
  type BoardResponse,
  type BySalesResponse,
  type CustomerListItem,
  type CustomerListQuery,
  type SalesGroup,
} from '@hc/shared';
import type { Db } from '../db/client';
import { salespersons } from '../db/schema';
import { filterCustomers, listStatuses, urgencyCompare } from '../customers/customers';
import type { AuthUser } from '../http/types';

type FilterQuery = Partial<CustomerListQuery>;

/** 看板：每个状态一列，没有“未设置”列；列内最急的在上面 */
export function boardView(db: Db, now: Date, actor: AuthUser, query: FilterQuery): BoardResponse {
  const items = filterCustomers(db, now, actor, { ...query, trash: undefined });
  const statuses = listStatuses(db);
  const byStatus = new Map<string, CustomerListItem[]>(statuses.map((s) => [s.key, []]));
  for (const item of items) {
    const key = item.status && byStatus.has(item.status.key) ? item.status.key : NEW_CUSTOMER_STATUS;
    byStatus.get(key)?.push(item);
  }
  return {
    columns: statuses.map((status) => ({ status, items: (byStatus.get(status.key) ?? []).sort(urgencyCompare) })),
    total: items.length,
  };
}

/**
 * 把客户按归属销售分组，并算出每位销售的活跃数、超期数、本周已更新（第 9 节的口径）。
 * 列出在职的销售（名下暂时没有客户也列出来），以及客户里出现的销售；传了 onlyId 就只要这一位。
 * 按销售标签和首页的“本周跟进”都用它。
 */
export function groupBySalesperson(db: Db, items: CustomerListItem[], onlyId?: number): SalesGroup[] {
  const byOwner = new Map<number, CustomerListItem[]>();
  for (const item of items) byOwner.set(item.owner.id, [...(byOwner.get(item.owner.id) ?? []), item]);
  const people = db
    .select({ id: salespersons.id, name: salespersons.name, active: salespersons.active })
    .from(salespersons)
    .orderBy(asc(salespersons.id))
    .all();
  return people
    .filter((p) => (onlyId !== undefined ? p.id === onlyId : p.active || byOwner.has(p.id)))
    .map((salesperson) => {
      const list = (byOwner.get(salesperson.id) ?? []).sort(urgencyCompare);
      const active = list.filter((i) => !i.status?.terminal);
      return {
        salesperson,
        activeCount: active.length,
        overdueCount: list.filter((i) => i.reminder.kind === 'over').length,
        dueCount: list.filter((i) => i.reminder.kind === 'due').length,
        updatedThisWeek: active.filter((i) => i.updatedThisWeek).length,
        items: list,
      };
    });
}

/** 按销售：每位销售一栏，活跃客户数、超期数、本周已更新 X / Y，客户按超期周数排 */
export function bySalesView(db: Db, now: Date, actor: AuthUser, query: FilterQuery): BySalesResponse {
  const items = filterCustomers(db, now, actor, { ...query, trash: undefined });
  return { groups: groupBySalesperson(db, items, query.salespersonId), total: items.length };
}
