/**
 * 跟进（规则文档 2.2、3.2、第 7 节）：新增跟进、修改跟进、看板上改状态。
 * 客户的当前状态和最近动向日期由这里统一重算，不在别处各写一套。
 */
import { eq } from 'drizzle-orm';
import {
  activityClockDate,
  beijingDate,
  NEW_CUSTOMER_STATUS,
  type ChangeStatusInput,
  type CreateFollowupInput,
  type UpdateFollowupInput,
} from '@hc/shared';
import type { Db } from '../db/client';
import { customers, followupEdits, followups, followupStatuses } from '../db/schema';
import { assertVisible } from '../customers/scope';
import { badRequest, forbidden, notFound } from '../http/errors';
import type { AuthUser } from '../http/types';
import { authorNameOf, canEditFollowup } from './timeline';

function statusOf(db: Db, key: string) {
  const status = db.select().from(followupStatuses).where(eq(followupStatuses.key, key)).get();
  if (!status) throw badRequest('没有这个状态', { statusKey: '没有这个状态' });
  return status;
}

/** 要写跟进的客户：看不到的当作不存在（2.3）；回收站里的不能写 */
function customerForWrite(db: Db, actor: AuthUser, id: number) {
  const row = db.select().from(customers).where(eq(customers.id, id)).get();
  assertVisible(actor, row);
  if (row.deletedAt) throw badRequest('客户在回收站里，先恢复再写跟进');
  return row;
}

/**
 * 重算客户的当前状态和最近动向日期（3.2 里两个“系统自动维护”的字段）。
 * 当前状态 = 按周期排序后，最新一条有状态的跟进（第 7 节）；同一天的按写入先后。
 */
export function refreshCustomerState(db: Db, customerId: number, at: string): void {
  const rows = db.select().from(followups).where(eq(followups.customerId, customerId)).all();
  let latest: { key: string; periodStart: string; id: number } | null = null;
  let lastActivityOn: string | null = null;
  for (const f of rows) {
    if (f.statusKey && (!latest || f.periodStart > latest.periodStart || (f.periodStart === latest.periodStart && f.id > latest.id))) {
      latest = { key: f.statusKey, periodStart: f.periodStart, id: f.id };
    }
    if (f.kind === 'activity') {
      const on = activityClockDate(f.periodStart, f.periodType);
      if (!lastActivityOn || on > lastActivityOn) lastActivityOn = on;
    }
  }
  db.update(customers)
    .set({ ...(latest ? { currentStatusKey: latest.key } : {}), lastActivityOn, updatedAt: at })
    .where(eq(customers.id, customerId))
    .run();
}

export interface CreateFollowupResult {
  id: number;
  customerName: string;
  statusKey: string;
}

/** 新增跟进：记在今天，算一次动向，超期从今天重新计时 */
export function createFollowup(db: Db, now: Date, actor: AuthUser, customerId: number, input: CreateFollowupInput): CreateFollowupResult {
  const customer = customerForWrite(db, actor, customerId);
  const statusKey = input.statusKey ?? customer.currentStatusKey ?? NEW_CUSTOMER_STATUS;
  statusOf(db, statusKey);
  const at = now.toISOString();
  let id = 0;
  db.transaction(() => {
    id = db
      .insert(followups)
      .values({
        customerId,
        kind: 'activity',
        statusKey,
        note: input.note,
        periodStart: beijingDate(now),
        periodType: 'day',
        source: 'manual',
        authorUserId: actor.id,
        authorName: authorNameOf(actor),
        salespersonId: customer.ownerSalespersonId,
        createdAt: at,
        updatedAt: at,
      })
      .returning({ id: followups.id })
      .get().id;
    refreshCustomerState(db, customerId, at);
  });
  return { id, customerName: customer.name, statusKey };
}

export interface UpdateFollowupResult {
  customerId: number;
  customerName: string;
  changes: Array<{ field: 'note' | 'status'; from: string | null; to: string }>;
}

/** 修改跟进：每个改动的字段记一条改前改后，修改次数加一（第 7 节：所有修改都留痕） */
export function updateFollowup(db: Db, now: Date, actor: AuthUser, followupId: number, input: UpdateFollowupInput): UpdateFollowupResult {
  const f = db.select().from(followups).where(eq(followups.id, followupId)).get();
  const customer = f ? db.select().from(customers).where(eq(customers.id, f.customerId)).get() : undefined;
  // 看不到这个客户，就当这条跟进不存在（2.3）
  if (!f || !customer || (actor.role === 'sales' && customer.ownerSalespersonId !== actor.salespersonId)) throw notFound('跟进不存在');
  if (customer.deletedAt) throw badRequest('客户在回收站里，先恢复再修改');
  if (!canEditFollowup(actor, f, customer)) {
    throw forbidden(f.kind !== 'activity' ? '系统自动记的这一条不能修改' : '只能修改自己写的跟进，或周报导入的跟进');
  }

  const changes: UpdateFollowupResult['changes'] = [];
  if (input.note !== undefined && input.note !== f.note) changes.push({ field: 'note', from: f.note, to: input.note });
  if (input.statusKey !== undefined && input.statusKey !== f.statusKey) {
    statusOf(db, input.statusKey);
    changes.push({ field: 'status', from: f.statusKey, to: input.statusKey });
  }
  if (changes.length === 0) return { customerId: customer.id, customerName: customer.name, changes };

  const at = now.toISOString();
  db.transaction(() => {
    db.update(followups)
      .set({
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.statusKey !== undefined ? { statusKey: input.statusKey } : {}),
        editCount: f.editCount + 1,
        updatedAt: at,
      })
      .where(eq(followups.id, f.id))
      .run();
    for (const c of changes) {
      db.insert(followupEdits)
        .values({ followupId: f.id, field: c.field, oldValue: c.from, newValue: c.to, editorUserId: actor.id, editorName: authorNameOf(actor), editedAt: at })
        .run();
    }
    if (changes.some((c) => c.field === 'status')) refreshCustomerState(db, customer.id, at);
  });
  return { customerId: customer.id, customerName: customer.name, changes };
}

export interface ChangeStatusResult {
  customerName: string;
  from: string | null;
  to: string;
  followupId: number;
  withNote: boolean;
}

/**
 * 看板拖动换列、卡片菜单“改状态”（第 7 节）：
 * 写了说明，记一条动向，超期重新计时；没写说明，只改状态，时间线记一条“状态变更”，超期提醒照旧。
 */
export function changeStatus(db: Db, now: Date, actor: AuthUser, customerId: number, input: ChangeStatusInput): ChangeStatusResult {
  const customer = customerForWrite(db, actor, customerId);
  const target = statusOf(db, input.statusKey);
  if (customer.currentStatusKey === target.key) throw badRequest('已经是这个状态了', { statusKey: '已经是这个状态了' });
  const fromLabel = customer.currentStatusKey ? statusOf(db, customer.currentStatusKey).label : '无';
  const note = input.note?.trim() ?? '';
  const at = now.toISOString();
  let followupId = 0;
  db.transaction(() => {
    followupId = db
      .insert(followups)
      .values({
        customerId,
        kind: note ? 'activity' : 'status_changed',
        statusKey: target.key,
        note: note || `从「${fromLabel}」改为「${target.label}」`,
        periodStart: beijingDate(now),
        periodType: 'day',
        source: note ? 'manual' : 'system',
        authorUserId: actor.id,
        authorName: authorNameOf(actor),
        salespersonId: customer.ownerSalespersonId,
        createdAt: at,
        updatedAt: at,
      })
      .returning({ id: followups.id })
      .get().id;
    refreshCustomerState(db, customerId, at);
  });
  return { customerName: customer.name, from: customer.currentStatusKey, to: target.key, followupId, withNote: note !== '' };
}
