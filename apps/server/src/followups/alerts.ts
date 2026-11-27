/**
 * 铃铛（规则文档 6.1、第 8 节、3.2）：超期提醒、“今天不再提示”、站内消息。
 * - 提醒：已超期和本周到期的客户。销售收到自己的，管理层和主管理员收到全部（D7）。
 * - 今天不再提示：按账号存在服务器上，第二天自动恢复；只收起铃铛角标，列表照常。
 * - 消息：只发给有账号的人，保留 90 天；管理层不收冲突消息，所以管理层的铃铛里只有提醒。
 */
import { and, count, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { beijingDate, type NotificationsResponse, type RemindersResponse } from '@hc/shared';
import type { Db } from '../db/client';
import { alertSnoozes, customers, notifications } from '../db/schema';
import { filterCustomers, urgencyCompare } from '../customers/customers';
import { customerScope } from '../customers/scope';
import type { AuthUser } from '../http/types';

export const NOTIFICATION_KEEP_DAYS = 90;
const DAY_MS = 86_400_000;
const NOTIFICATION_LIST_LIMIT = 50;

export function reminders(db: Db, now: Date, actor: AuthUser): RemindersResponse {
  const items = filterCustomers(db, now, actor, {})
    .filter((i) => i.reminder.kind === 'over' || i.reminder.kind === 'due')
    .sort(urgencyCompare);
  const snoozed = db
    .select({ d: alertSnoozes.snoozeDate })
    .from(alertSnoozes)
    .where(and(eq(alertSnoozes.userId, actor.id), eq(alertSnoozes.snoozeDate, beijingDate(now))))
    .get();
  return { items, snoozedToday: !!snoozed };
}

export function snoozeToday(db: Db, now: Date, actor: AuthUser): void {
  db.insert(alertSnoozes).values({ userId: actor.id, snoozeDate: beijingDate(now) }).onConflictDoNothing().run();
}

/** 以前日期的“不再提示”已经没用了 */
export function purgeOldSnoozes(db: Db, now: Date): void {
  db.delete(alertSnoozes).where(lt(alertSnoozes.snoozeDate, beijingDate(now))).run();
}

function keepSince(now: Date): string {
  return new Date(now.getTime() - NOTIFICATION_KEEP_DAYS * DAY_MS).toISOString();
}

export function listNotifications(db: Db, now: Date, actor: AuthUser): NotificationsResponse {
  const since = keepSince(now);
  const mine = and(eq(notifications.userId, actor.id), gte(notifications.createdAt, since));
  const rows = db
    .select()
    .from(notifications)
    .where(mine)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(NOTIFICATION_LIST_LIMIT)
    .all();
  const unread = db.select({ n: count() }).from(notifications).where(and(mine, isNull(notifications.readAt))).get()?.n ?? 0;

  // 消息里的客户只有还能打开时才给链接：转出去的、判给别人的客户，销售已经看不到了
  const customerIds = [...new Set(rows.map((r) => r.customerId).filter((id): id is number => id !== null))];
  const visible = new Set(
    customerIds.length > 0
      ? db
          .select({ id: customers.id })
          .from(customers)
          .where(and(inArray(customers.id, customerIds), isNull(customers.deletedAt), customerScope(actor)))
          .all()
          .map((r) => r.id)
      : [],
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      body: r.body,
      customerId: r.customerId !== null && visible.has(r.customerId) ? r.customerId : null,
      createdAt: r.createdAt,
      readAt: r.readAt,
    })),
    unread,
  };
}

/** 标为已读；不传 ids 表示全部。只能标自己的 */
export function markNotificationsRead(db: Db, now: Date, actor: AuthUser, ids?: number[]): void {
  if (ids && ids.length === 0) return;
  db.update(notifications)
    .set({ readAt: now.toISOString() })
    .where(and(eq(notifications.userId, actor.id), isNull(notifications.readAt), ids ? inArray(notifications.id, ids) : undefined))
    .run();
}

export function purgeOldNotifications(db: Db, now: Date): number {
  return db.delete(notifications).where(lt(notifications.createdAt, keepSince(now))).run().changes;
}
