import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { customers, followups, followupStatuses, salespersons, users } from '../src/db/schema';
import { ensureBuiltinStatuses } from '../src/db/migrate';
import type { DatabaseHandle } from '../src/db/client';
import { testDatabase } from './helpers';

let h: DatabaseHandle;
beforeEach(() => {
  h = testDatabase();
});
afterEach(() => h.sqlite.close());

function addSalesperson(name = '陈静') {
  return h.db.insert(salespersons).values({ name }).returning().get();
}

function addUser(values: Partial<typeof users.$inferInsert> & { username: string }) {
  return h.db
    .insert(users)
    .values({ usernameNorm: values.username.toLowerCase(), passwordHash: 'x', role: 'manager', ...values })
    .returning()
    .get();
}

function addCustomer(name: string, ownerId: number) {
  return h.db
    .insert(customers)
    .values({ name, nameNorm: name, ownerSalespersonId: ownerId, firstReportedOn: '2026-11-20', currentStatusKey: 'new' })
    .returning()
    .get();
}

describe('数据库迁移', () => {
  it('建好规则文档 3.2 里的 16 张表，加上清宝的 2 张（16.4）', () => {
    const tables = h.sqlite
      .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'")
      .all()
      .map((r) => (r as { name: string }).name)
      .sort();
    expect(tables).toEqual([
      'alert_snoozes', 'assistant_conversations', 'assistant_messages', 'audit_events', 'case_notes', 'claims', 'conflict_cases', 'customer_aliases', 'customers',
      'distinct_pairs', 'followup_edits', 'followup_statuses', 'followups', 'notifications', 'salesperson_aliases',
      'salespersons', 'sessions', 'users',
    ]);
  });

  it('补齐 7 个内置状态，重复执行不重复插入，“新增客户”默认 2 周', () => {
    ensureBuiltinStatuses(h.db);
    const rows = h.db.select().from(followupStatuses).all();
    expect(rows).toHaveLength(7);
    expect(rows.find((r) => r.key === 'new')?.defaultThresholdWeeks).toBe(2);
  });

  it('已有的状态不会被覆盖（迁移来的旧数据保留原样）', () => {
    h.db.update(followupStatuses).set({ defaultThresholdWeeks: 3 }).where(eq(followupStatuses.key, 'green')).run();
    ensureBuiltinStatuses(h.db);
    expect(h.db.select().from(followupStatuses).where(eq(followupStatuses.key, 'green')).get()?.defaultThresholdWeeks).toBe(3);
  });
});

describe('数据库保证的唯一性', () => {
  it('全库只能有 1 个在用的主管理员', () => {
    addUser({ username: 'boss', role: 'super_admin' });
    expect(() => addUser({ username: 'boss2', role: 'super_admin' })).toThrow(/UNIQUE/);
  });

  it('删除到回收站的主管理员不占名额', () => {
    addUser({ username: 'old-boss', role: 'super_admin', deletedAt: '2026-11-01T00:00:00.000Z' });
    expect(() => addUser({ username: 'boss', role: 'super_admin' })).not.toThrow();
  });

  it('在用的用户名不区分大小写唯一；删掉的账号名可以给新账号用', () => {
    addUser({ username: 'Manager' });
    expect(() => addUser({ username: 'manager' })).toThrow(/UNIQUE/);
    h.db.update(users).set({ deletedAt: '2026-11-01T00:00:00.000Z' }).run();
    expect(() => addUser({ username: 'manager' })).not.toThrow();
  });

  it('销售账号必须绑定销售身份，一个销售身份只能绑一个在用账号', () => {
    expect(() => addUser({ username: 'sale1', role: 'sales' })).toThrow(/CHECK/);
    const sp = addSalesperson();
    addUser({ username: 'sale1', role: 'sales', salespersonId: sp.id });
    expect(() => addUser({ username: 'sale2', role: 'sales', salespersonId: sp.id })).toThrow(/UNIQUE/);
  });

  it('客户标准化名在未删除的客户里唯一', () => {
    const sp = addSalesperson();
    const c = addCustomer('星河传媒', sp.id);
    expect(() => addCustomer('星河传媒', sp.id)).toThrow(/UNIQUE/);
    h.db.update(customers).set({ deletedAt: '2026-11-01T00:00:00.000Z' }).where(eq(customers.id, c.id)).run();
    expect(() => addCustomer('星河传媒', sp.id)).not.toThrow();
  });

  it('同一客户同一周只能有一条周报导入的动向，手工跟进不受限', () => {
    const sp = addSalesperson();
    const c = addCustomer('星河传媒', sp.id);
    const week = {
      customerId: c.id, kind: 'activity' as const, periodStart: '2026-11-16', periodType: 'week' as const,
      salespersonId: sp.id, note: '第一次导入',
    };
    h.db.insert(followups).values({ ...week, source: 'weekly_import' }).run();
    expect(() => h.db.insert(followups).values({ ...week, source: 'weekly_import' }).run()).toThrow(/UNIQUE/);
    expect(() => h.db.insert(followups).values({ ...week, source: 'manual', periodType: 'day' }).run()).not.toThrow();
  });

  it('销售身份名下还有客户时不能删除', () => {
    const sp = addSalesperson();
    addCustomer('星河传媒', sp.id);
    expect(() => h.db.delete(salespersons).where(eq(salespersons.id, sp.id)).run()).toThrow(/FOREIGN KEY/);
  });
});
