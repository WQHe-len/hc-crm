/**
 * 站内消息（规则文档 4.3、第 10 节）：冲突开单和裁定发给主管理员和当事销售，客户转移发给转出、转入的销售。
 * 只发给有账号的人；管理层不收冲突消息（D3）。消息里不写对方销售的姓名（2.3）。
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { NotificationKind } from '@hc/shared';
import type { Db } from '../db/client';
import { notifications, users } from '../db/schema';

export function superAdminIds(db: Db): number[] {
  return db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'super_admin'), eq(users.active, true), isNull(users.deletedAt)))
    .all()
    .map((r) => r.id);
}

/** 销售身份绑定的在用账号；没有账号时返回 null，这位销售就收不到消息 */
export function accountOf(db: Db, salespersonId: number): number | null {
  return (
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.salespersonId, salespersonId), eq(users.active, true), isNull(users.deletedAt)))
      .get()?.id ?? null
  );
}

export function notify(
  db: Db,
  now: Date,
  recipients: Array<number | null>,
  message: { kind: NotificationKind; body: string; caseId?: number; customerId?: number },
): void {
  const ids = [...new Set(recipients.filter((id): id is number => id !== null))];
  for (const userId of ids) {
    db.insert(notifications)
      .values({
        userId,
        kind: message.kind,
        body: message.body,
        caseId: message.caseId ?? null,
        customerId: message.customerId ?? null,
        createdAt: now.toISOString(),
      })
      .run();
  }
}
