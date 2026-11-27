import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditEvents, followups, users } from '../src/db/schema';
import { PROTECTED_MESSAGE } from '../src/accounts/accounts';
import {
  createTestApp,
  DAY_MS,
  PW,
  seedAccount,
  seedCustomer,
  seedSalesperson,
  seedSuperAdmin,
  TestClient,
} from './helpers';

let t: ReturnType<typeof createTestApp>;
let admin: TestClient;
let bossId: number;
let chen: { id: number };
let zhou: { id: number };

beforeEach(async () => {
  t = createTestApp();
  bossId = (await seedSuperAdmin(t.db)).id;
  chen = seedSalesperson(t.db, '陈静');
  zhou = seedSalesperson(t.db, '周航');
  admin = new TestClient(t.app);
  await admin.login('boss', PW.admin);
});
afterEach(() => t.sqlite.close());

const newManager = { username: 'limgr', password: PW.manager, role: 'manager' };

describe('权限', () => {
  it('只有主管理员能管账号', async () => {
    await seedAccount(t.db, { username: 'mgr', role: 'manager' });
    const mgr = new TestClient(t.app);
    await mgr.login('mgr', PW.manager);
    const res = await mgr.get('/api/admin/users');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('没有权限做这件事');
  });
});

describe('新建账号', () => {
  it('新账号必须改初始密码；列表里主管理员排第一并标为受保护', async () => {
    const res = await admin.post('/api/admin/users', newManager);
    expect(res.status).toBe(201);
    const list = (await admin.get('/api/admin/users')).body;
    expect(list.map((u: { username: string }) => u.username)).toEqual(['boss', 'limgr']);
    expect(list[0]).toMatchObject({ protected: true, role: 'super_admin' });
    expect(list[1]).toMatchObject({ protected: false, mustChangePassword: true, salesperson: null, daysLeft: null });
  });

  it('账号名不区分大小写，不能和在用账号重复', async () => {
    await admin.post('/api/admin/users', newManager);
    const res = await admin.post('/api/admin/users', { ...newManager, username: 'LIMGR' });
    expect(res.status).toBe(409);
    expect(res.body.fields).toEqual({ username: '这个账号名已经有人用了' });
  });

  it('销售账号必须绑定销售身份，一个身份只能绑一个账号', async () => {
    const missing = await admin.post('/api/admin/users', { username: 'chen', password: PW.sales, role: 'sales' });
    expect(missing.status).toBe(400);
    expect(missing.body.fields).toEqual({ salespersonId: '销售账号要绑定一个销售身份' });
    expect((await admin.post('/api/admin/users', { username: 'chen', password: PW.sales, role: 'sales', salespersonId: chen.id })).status).toBe(201);
    const dup = await admin.post('/api/admin/users', { username: 'chen2', password: PW.sales, role: 'sales', salespersonId: chen.id });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('这个销售身份已经绑定了账号 chen');
  });

  it('管理层账号不绑定销售身份；密码太短不行', async () => {
    const withSp = await admin.post('/api/admin/users', { ...newManager, salespersonId: chen.id });
    expect(withSp.body.fields).toEqual({ salespersonId: '管理层账号不绑定销售身份' });
    const short = await admin.post('/api/admin/users', { ...newManager, password: 'short' });
    expect(short.body.fields).toEqual({ password: '至少 8 位，需要同时包含字母和数字' });
  });

  it('不能通过接口建主管理员', async () => {
    const res = await admin.post('/api/admin/users', { ...newManager, role: 'super_admin' });
    expect(res.status).toBe(400);
  });
});

describe('修改账号', () => {
  it('销售改成管理层：自动解除销售身份绑定，原有登录失效', async () => {
    const { id } = await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
    const user = new TestClient(t.app);
    await user.login('chen', PW.sales);
    const res = await admin.patch(`/api/admin/users/${id}`, { role: 'manager' });
    expect(res.status).toBe(200);
    expect(t.db.select().from(users).where(eq(users.id, id)).get()?.salespersonId).toBeNull();
    expect((await user.get('/api/me')).status).toBe(401);
  });

  it('改绑到别的销售身份', async () => {
    const { id } = await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
    expect((await admin.patch(`/api/admin/users/${id}`, { salespersonId: zhou.id })).status).toBe(200);
    const list = (await admin.get('/api/admin/users')).body;
    expect(list.find((u: { id: number }) => u.id === id).salesperson).toEqual({ id: zhou.id, name: '周航' });
  });

  it('停用销售账号时，名下还有客户就提醒转移', async () => {
    const { id } = await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
    seedCustomer(t.db, '星河传媒', chen.id);
    const res = await admin.patch(`/api/admin/users/${id}`, { active: false });
    expect(res.body).toEqual({ ok: true, warning: '陈静 名下还有 1 个客户，记得在客户页转给别人' });
  });

  it('重置密码：对方下次登录必须改密码，原有登录失效', async () => {
    const { id } = await seedAccount(t.db, { username: 'mgr', role: 'manager' });
    const user = new TestClient(t.app);
    await user.login('mgr', PW.manager);
    expect((await admin.post(`/api/admin/users/${id}/reset-password`, { password: PW.next })).status).toBe(200);
    expect((await user.get('/api/me')).status).toBe(401);
    expect((await user.login('mgr', PW.next)).body.mustChangePassword).toBe(true);
  });

  it('主管理员账号受保护：不能修改、重置、删除', async () => {
    for (const res of [
      await admin.patch(`/api/admin/users/${bossId}`, { active: false }),
      await admin.post(`/api/admin/users/${bossId}/reset-password`, { password: PW.next }),
      await admin.del(`/api/admin/users/${bossId}`),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toBe(PROTECTED_MESSAGE);
    }
  });

  it('每次修改都写审计，记下改前改后', async () => {
    const { id } = await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
    await admin.patch(`/api/admin/users/${id}`, { salespersonId: zhou.id });
    const event = t.db.select().from(auditEvents).where(eq(auditEvents.action, 'account.update')).get();
    expect(event).toMatchObject({ username: 'boss', objectName: 'chen' });
    expect(JSON.parse(event?.detail ?? '{}')).toEqual({ salesperson: { from: '陈静', to: '周航' } });
  });
});

describe('账号回收站', () => {
  it('删除后进回收站，账号名可以给新账号用；原账号恢复时提示被占用', async () => {
    const { id } = await seedAccount(t.db, { username: 'limgr', role: 'manager' });
    expect((await admin.del(`/api/admin/users/${id}`)).status).toBe(200);
    const trash = (await admin.get('/api/admin/users?trash=1')).body;
    expect(trash).toHaveLength(1);
    expect(trash[0]).toMatchObject({ username: 'limgr', daysLeft: 30 });
    expect((await admin.post('/api/admin/users', newManager)).status).toBe(201);
    const restore = await admin.post(`/api/admin/users/${id}/restore`);
    expect(restore.status).toBe(409);
    expect(restore.body.error).toBe('账号名 limgr 已经被别的账号占用，不能恢复');
  });

  it('回收站里的账号不能修改，恢复后可以', async () => {
    const { id } = await seedAccount(t.db, { username: 'limgr', role: 'manager' });
    await admin.del(`/api/admin/users/${id}`);
    expect((await admin.patch(`/api/admin/users/${id}`, { active: false })).status).toBe(400);
    expect((await admin.post(`/api/admin/users/${id}/restore`)).status).toBe(200);
    expect((await admin.patch(`/api/admin/users/${id}`, { active: false })).status).toBe(200);
  });

  it('彻底删除：审计记录保留，写过的跟进只留姓名', async () => {
    const { id } = await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: chen.id });
    const customer = seedCustomer(t.db, '星河传媒', chen.id);
    t.db.insert(followups).values({
      customerId: customer.id, kind: 'activity', periodStart: '2026-11-20', periodType: 'day',
      source: 'manual', authorUserId: id, authorName: '陈静', salespersonId: chen.id, note: '拜访',
    }).run();
    expect((await admin.del(`/api/admin/users/${id}/purge`)).status).toBe(400);
    await admin.del(`/api/admin/users/${id}`);
    expect((await admin.del(`/api/admin/users/${id}/purge`)).status).toBe(200);
    expect(t.db.select().from(users).where(eq(users.id, id)).get()).toBeUndefined();
    const fu = t.db.select().from(followups).get();
    expect(fu).toMatchObject({ authorUserId: null, authorName: '陈静' });
    const actions = t.db.select().from(auditEvents).all().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['account.delete', 'account.purge']));
  });

  it('回收站里超过 30 天的账号自动彻底删除', async () => {
    const { id } = await seedAccount(t.db, { username: 'limgr', role: 'manager' });
    await admin.del(`/api/admin/users/${id}`);
    t.clock.advance(29 * DAY_MS);
    await admin.login('boss', PW.admin); // 登录 7 天就过期了，重新登录
    expect((await admin.get('/api/admin/users?trash=1')).body[0].daysLeft).toBe(1);
    t.clock.advance(2 * DAY_MS);
    await admin.login('boss', PW.admin);
    expect((await admin.get('/api/admin/users?trash=1')).body).toEqual([]);
    const purged = t.db.select().from(auditEvents).where(eq(auditEvents.action, 'account.purge')).get();
    expect(JSON.parse(purged?.detail ?? '{}')).toEqual({ reason: '回收站到期' });
  });
});
