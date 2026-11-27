/**
 * 按角色取数据的统一入口（规则文档 2.3）。所有客户相关的查询都从这里取条件，
 * 不允许各个接口自己写过滤条件——旧版的越权漏洞，就是某个接口自己写漏了。
 */
import { eq, type SQL } from 'drizzle-orm';
import { customers } from '../db/schema';
import { notFound } from '../http/errors';
import type { AuthUser } from '../http/types';

/** 客户的可见范围：销售只看本人名下；管理层和主管理员看全部 */
export function customerScope(user: AuthUser): SQL | undefined {
  if (user.role === 'sales') return eq(customers.ownerSalespersonId, user.salespersonId ?? -1);
  return undefined;
}

/** 单个客户：看不到的一律当作“不存在”，不提示“无权限”，避免暴露这条记录存在 */
export function assertVisible(user: AuthUser, customer: { ownerSalespersonId: number } | undefined): asserts customer {
  if (!customer) throw notFound('客户不存在');
  if (user.role === 'sales' && customer.ownerSalespersonId !== user.salespersonId) throw notFound('客户不存在');
}

export const isManagerLike = (user: AuthUser) => user.role === 'manager' || user.role === 'super_admin';
