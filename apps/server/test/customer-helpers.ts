import { eq } from 'drizzle-orm';
import { conflictCases, customers, notifications, users } from '../src/db/schema';
import { createTestApp, PW, seedAccount, seedSalesperson, seedSuperAdmin, TestClient } from './helpers';

/**
 * 客户相关测试的公共场景：主管理员 boss、管理层 mgr、两位销售（陈静、周航）各有账号，另有一位没账号的林悦。
 */
export async function customerWorld() {
  const t = createTestApp();
  await seedSuperAdmin(t.db);
  const chen = seedSalesperson(t.db, '陈静');
  const zhou = seedSalesperson(t.db, '周航');
  const lin = seedSalesperson(t.db, '林悦');
  await seedAccount(t.db, { username: 'mgr', role: 'manager' });
  await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
  await seedAccount(t.db, { username: 'zhou', role: 'sales', salespersonId: zhou.id });
  const admin = new TestClient(t.app);
  const mgr = new TestClient(t.app);
  const chenC = new TestClient(t.app);
  const zhouC = new TestClient(t.app);
  await admin.login('boss', PW.admin);
  await mgr.login('mgr', PW.manager);
  await chenC.login('chen', PW.sales);
  await zhouC.login('zhou', PW.sales);
  return { t, sp: { chen, zhou, lin }, admin, mgr, chen: chenC, zhou: zhouC };
}

export type World = Awaited<ReturnType<typeof customerWorld>>;

export function customerByName(w: World, name: string) {
  return w.t.db.select().from(customers).where(eq(customers.name, name)).get();
}

export function casesOf(w: World, customerId: number) {
  return w.t.db.select().from(conflictCases).where(eq(conflictCases.customerId, customerId)).all();
}

export function notificationsFor(w: World, username: string) {
  const user = w.t.db.select({ id: users.id }).from(users).where(eq(users.usernameNorm, username)).get();
  if (!user) return [];
  return w.t.db.select().from(notifications).where(eq(notifications.userId, user.id)).all();
}
